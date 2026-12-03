#include "audio_engine.h"
#include "auto_mix.h"
#include "auto_mix_preparation.h"
#include "output_clip_guard.h"
#include "transition_render.h"
#include <cmath>
#include "logger.h"
#include <chrono>
#include <cstdlib>
#include <exception>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <stdexcept>

using namespace std::chrono_literals;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(std::string(__func__) + ":" + std::to_string(__LINE__) + ": " + #x); } while (0)

static void wait_for_mix_plan(AudioEngine& engine) {
    const auto deadline = std::chrono::steady_clock::now() + 10s;
    while (engine.auto_mix_preparing() && std::chrono::steady_clock::now() < deadline)
        std::this_thread::sleep_for(1ms);
    CHECK(!engine.auto_mix_preparing());
}
static bool prepare_next(AudioEngine& engine, const std::string& path) {
    const bool ready = engine.set_next_track(path);
    wait_for_mix_plan(engine);
    return ready;
}
struct BackendState {
    std::atomic<unsigned> events{0};
    std::atomic<int> opens{0}, stops_in_flight{0};
    std::atomic<bool> overlap{false}, slow_stop{false}, stop_entered{false}, fail_flush{false}, fail_open{false};
    std::atomic<int> frames{64};
    std::atomic<int> longest_silence{0};
    std::atomic<int64_t> rendered_frames{0};
    bool capture_output = false;
    std::vector<float> captured;
    std::atomic<bool> hold_output{false};
};

class FakeBackend : public AudioBackend {
public:
    explicit FakeBackend(std::shared_ptr<BackendState> state) : shared_(std::move(state)) {}
    ~FakeBackend() override { close(); }
    std::vector<DeviceInfo> enumerate_devices() override { return {}; }
    AudioFormat open(const std::wstring&, const AudioFormat& requested, AudioCallback callback) override {
        ++shared_->opens;
        if (shared_->fail_open) return {};
        format_ = requested; callback_ = std::move(callback); return format_;
    }
    bool start() override {
        running_ = true;
        render_ = std::thread([this] {
            std::vector<float> output(256 * format_.channels);
            auto next_tick = std::chrono::steady_clock::now();
            while (running_) {
                if (!shared_->hold_output) {
                    callback_(output.data(), shared_->frames.load(), format_.channels);
                    shared_->rendered_frames += shared_->frames.load();
                    if (shared_->capture_output)
                        shared_->captured.insert(shared_->captured.end(), output.begin(), output.begin() + shared_->frames.load() * format_.channels);
                    for (int i = 0; i < shared_->frames.load(); ++i) {
                        float peak = 0;
                        for (int c = 0; c < format_.channels; ++c)
                            peak = std::max(peak, std::abs(output[i * format_.channels + c]));
                        if (peak > 1e-6f) { heard_ = true; silent_ = 0; }
                        else if (heard_) {
                            ++silent_;
                            if (silent_ > shared_->longest_silence) shared_->longest_silence = silent_;
                        }
                    }
                }
                // Advance the simulated device clock at twice the audio rate. Sleeping
                // after each callback adds processing and scheduler overhead to
                // every tick, making the test run at different rates per OS.
                next_tick += std::chrono::nanoseconds(
                    1000000000LL * shared_->frames.load() / (format_.sample_rate * 2));
                std::this_thread::sleep_until(next_tick);
            }
        });
        return true;
    }
    bool stop() override {
        if (shared_->stops_in_flight.fetch_add(1) != 0) shared_->overlap = true;
        shared_->stop_entered = true;
        if (shared_->slow_stop) std::this_thread::sleep_for(150ms);
        running_ = false;
        if (render_.joinable()) render_.join();
        --shared_->stops_in_flight;
        return true;
    }
    void close() override {
        if (shared_->stops_in_flight != 0) shared_->overlap = true;
        if (running_) stop();
    }
    void flush() override {}
    bool flush_checked() override { return !shared_->fail_flush; }
    unsigned take_events() override { return shared_->events.exchange(0); }
    BackendType type() const override { return BackendType::ASIO; }
    AudioFormat current_format() const override { return format_; }
    bool is_active() const override { return running_; }
    int buffer_size_frames() const override { return shared_->frames; }
    double latency_ms() const override { return 2; }
private:
    std::shared_ptr<BackendState> shared_;
    AudioCallback callback_;
    AudioFormat format_{};
    std::atomic<bool> running_{false};
    std::thread render_;
    bool heard_ = false;
    int silent_ = 0;
};

class FakeFactory : public AudioBackendFactory {
public:
    std::shared_ptr<BackendState> shared = std::make_shared<BackendState>();
    std::unique_ptr<AudioBackend> create(BackendType) override { return std::make_unique<FakeBackend>(shared); }
    std::vector<DeviceInfo> enumerate_devices() override { return {}; }
    bool supports(BackendType) const override { return true; }
};

static void wave(const char* path, int audible_seconds, int silent_seconds, double frequency, double amplitude = 12000) {
    const int frames = 48000 * (audible_seconds + silent_seconds);
    std::ofstream file(path, std::ios::binary);
    const auto word = [&](uint32_t value, int bytes) {
        for (int i = 0; i < bytes; ++i) file.put(static_cast<char>(value >> (i * 8)));
    };
    file.write("RIFF", 4); word(36 + frames * 4, 4); file.write("WAVEfmt ", 8);
    word(16, 4); word(1, 2); word(2, 2); word(48000, 4); word(192000, 4);
    word(4, 2); word(16, 2); file.write("data", 4); word(frames * 4, 4);
    for (int i = 0; i < frames; ++i) {
        const int16_t sample = i < audible_seconds * 48000
            ? static_cast<int16_t>(amplitude * std::sin(i * frequency * 6.28318530718 / 48000)) : 0;
        word(static_cast<uint16_t>(sample), 2); word(static_cast<uint16_t>(sample), 2);
    }
}
static void descriptors_and_envelopes() {
    std::vector<float> low(4800), high(4800);
    for (int i = 0; i < 4800; ++i) {
        low[i] = 0.25f * std::sin(i * 220 * 6.28318530718 / 48000);
        high[i] = 0.25f * std::sin(i * 5000 * 6.28318530718 / 48000);
    }
    const auto a = auto_mix::summarize({auto_mix::measure(low.data(), 4800, 1, 4800)}, 0, 4800);
    const auto b = auto_mix::summarize({auto_mix::measure(high.data(), 4800, 1, 4800)}, 0, 4800);
    CHECK(auto_mix::difference(a, a) < 0.001);
    CHECK(auto_mix::difference(a, b) > 0.99);
    CHECK(auto_mix::overlap_frames(240000, 48000, auto_mix::difference(a, b)) == 180000); // 3.75s, not a short cut
    CHECK(auto_mix::overlap_frames(240000, 48000, 0) == 240000);
    CHECK(auto_mix::overlap_frames(2400, 48000, 1) == 2400);
    CHECK(auto_mix::silence_threshold(0.25) < 0.001); // quiet reverb survives
    for (double separation : {0.0, 0.5, 1.0}) {
        auto first = auto_mix::gains(0, separation), last = auto_mix::gains(1, separation);
        CHECK(std::abs(first.first - 1) < 1e-6 && first.second == 0);
        CHECK(std::abs(last.first) < 1e-6 && std::abs(last.second - 1) < 1e-6);
        auto previous = first;
        for (int i = 1; i <= 1000; ++i) {
            const auto gain = auto_mix::gains(i / 1000.0f, separation);
            CHECK(gain.first <= previous.first && gain.second >= previous.second);
            CHECK(gain.first + gain.second >= 0.999f);
            previous = gain;
        }
    }
}
static void skip_long_tail(int silence, bool late, double amplitude = 12000, int overlap_ms = 5000, int incoming_seconds = 6, bool in_silence = false) {
    wave("mix-out.wav", 4, silence, 220, amplitude);
    wave("mix-in.wav", incoming_seconds, 0, 4321);
    auto factory = std::make_shared<FakeFactory>();
    factory->shared->frames = 256;
    AudioEngine engine(factory);
    std::atomic<int> transitions{0};
    std::atomic<bool> trimmed{false};
    Logger::instance().set_callback([&](LogLevel, const std::string& message) {
        if (message.find("Auto crossfade plan:") != std::string::npos &&
            (message.find("end=4150ms") != std::string::npos ||
             (in_silence && message.find("end=10150ms") != std::string::npos))) trimmed = true;
    });
    auto config = engine.transition_config();
    config.crossfade_enabled = true; config.crossfade_auto = true;
    config.crossfade_ms = overlap_ms; config.pause_fade_enabled = false;
    CHECK(engine.set_transition_config(config));
    CHECK(engine.open("mix-out.wav"));
    if (late) CHECK(engine.seek(in_silence ? 10000 : 3800));
    engine.set_track_ended_callback([&](const std::string& reason, const std::string&) {
        if (reason == "transition") ++transitions;
    });
    CHECK(prepare_next(engine, "mix-in.wav"));
    CHECK(trimmed);
    CHECK(engine.play());
    const auto deadline = std::chrono::steady_clock::now() + 3s;
    while (transitions == 0 && std::chrono::steady_clock::now() < deadline)
        std::this_thread::sleep_for(2ms);
    CHECK(transitions == 1); // untrimmed 24/74s would miss this deadline
    engine.stop();
    Logger::instance().set_callback({});
}

static std::vector<float> musical_signal(double bpm, int seconds, int rate = 48000, double phase = 0.12, bool irregular = false) {
    std::vector<float> pcm(static_cast<size_t>(seconds) * rate * 2);
    const double period = 60 / bpm;
    for (int i = 0; i < seconds * rate; ++i) {
        const double time = double(i) / rate;
        const int beat = static_cast<int>(std::floor(std::max(0.0, time - phase) / period));
        const double shift = irregular ? 0.11 * std::sin(beat * 2.17) : 0;
        const double within = time - phase - beat * period - shift;
        const double click = within >= 0 && within < 0.025
            ? (beat % 4 == 0 ? 0.7 : 0.4) * std::exp(-within * 180) * std::sin(within * 6.28318530718 * 1300) : 0;
        const double chord = 0.04 * (std::sin(time * 6.28318530718 * 261.625565) +
            std::sin(time * 6.28318530718 * 329.627557) + std::sin(time * 6.28318530718 * 391.995436));
        pcm[i * 2] = pcm[i * 2 + 1] = static_cast<float>(click + chord);
    }
    return pcm;
}
static void save_signal(const std::filesystem::path& path, const std::vector<float>& pcm, int rate = 48000, int channels = 2) {
    std::ofstream file(path, std::ios::binary);
    CHECK(file);
    const auto word = [&](uint32_t value, int bytes) {
        for (int i = 0; i < bytes; ++i) file.put(static_cast<char>(value >> (i * 8)));
    };
    file.write("RIFF", 4); word(36 + static_cast<uint32_t>(pcm.size() * 2), 4); file.write("WAVEfmt ", 8);
    word(16, 4); word(1, 2); word(channels, 2); word(rate, 4); word(rate * channels * 2, 4);
    word(channels * 2, 2); word(16, 2); file.write("data", 4); word(static_cast<uint32_t>(pcm.size() * 2), 4);
    for (float sample : pcm) word(static_cast<uint16_t>(static_cast<int16_t>(sample * 32767)), 2);
    CHECK(file);
}

static std::vector<float> decode_preview(Decoder& decoder, int64_t start, int frames, int channels) {
    CHECK(start == 0 || decoder.seek(start));
    std::vector<float> pcm(static_cast<size_t>(frames) * channels);
    int offset = 0;
    while (offset < frames) {
        const int count = decoder.decode(pcm.data() + static_cast<size_t>(offset) * channels,
            std::min(4096, frames - offset));
        CHECK(count >= 0);
        if (!count) break;
        offset += count;
    }
    pcm.resize(static_cast<size_t>(offset) * channels);
    return pcm;
}

static void preview_plan_file(const char* path) {
    std::ifstream manifest(path);
    std::string outgoing, incoming, output;
    CHECK(std::getline(manifest, outgoing) && std::getline(manifest, incoming) && std::getline(manifest, output));
    double overlap_seconds = 0, trim_seconds = 0, cue_seconds = 0;
    CHECK(manifest >> overlap_seconds >> trim_seconds >> cue_seconds);
    CHECK(overlap_seconds >= 0 && overlap_seconds <= 12 && trim_seconds >= 0 && trim_seconds <= 20 &&
        cue_seconds >= 0 && cue_seconds <= 20);
    std::vector<auto_mix::TransitionGains> envelope(65);
    for (auto& point : envelope) {
        for (auto& gain : point) {
            CHECK(manifest >> gain);
            CHECK(std::isfinite(gain) && gain >= 0 && gain <= 1);
        }
    }
    constexpr int rate = 48000, channels = 2, context = rate * 3;
    const int overlap = static_cast<int>(std::llround(overlap_seconds * rate));
    const int trim = static_cast<int>(std::llround(trim_seconds * rate));
    Decoder old_track, new_track;
    CHECK(old_track.open(outgoing, rate, channels) && new_track.open(incoming, rate, channels));
    CHECK(!old_track.track_info().is_dsd && !new_track.track_info().is_dsd);
    CHECK(old_track.total_samples() > 0 && new_track.total_samples() > 0);
    const int needed = context + overlap + trim;
    auto pcm = decode_preview(old_track, std::max<int64_t>(0, old_track.total_samples() - needed),
        needed + rate, channels);
    auto next_pcm = decode_preview(new_track, std::llround(cue_seconds * rate), overlap + context, channels);
    CHECK(pcm.size() > static_cast<size_t>(trim) * channels && !next_pcm.empty());
    pcm.resize(pcm.size() - static_cast<size_t>(trim) * channels);
    const auto overlap_samples = static_cast<size_t>(overlap) * channels;
    CHECK(pcm.size() >= overlap_samples && next_pcm.size() >= overlap_samples);
    const auto handoff_frame = pcm.size() / channels;
    if (overlap) auto_mix::render_transition(pcm.data() + pcm.size() - overlap_samples,
        next_pcm.data(), overlap, channels, rate, envelope);
    pcm.insert(pcm.end(), next_pcm.begin() + overlap_samples, next_pcm.end());
    const auto stats = OutputClipGuard::process(pcm.data(), static_cast<int>(pcm.size() / channels), channels);
    save_signal(std::filesystem::u8path(output), pcm, rate, channels);
    std::cout << "{\"guardedFrames\":" << stats.limited_frames
        << ",\"maxReductionDb\":" << stats.max_reduction_db
        << ",\"transitionStartSeconds\":" << static_cast<double>(handoff_frame - overlap) / rate
        << ",\"handoffSeconds\":" << static_cast<double>(handoff_frame) / rate
        << ",\"seconds\":" << static_cast<double>(pcm.size()) / (rate * channels) << "}\n";
}
static auto_mix::MusicalProfile profile(const std::vector<float>& pcm, int rate = 48000) {
    auto_mix::MusicalAnalyzer analyzer(rate, 2);
    // Deliberately use an unaligned chunk size, as the decoder does.
    for (size_t at = 0; at < pcm.size(); at += 3074) {
        const int frames = static_cast<int>(std::min<size_t>(3074, pcm.size() - at) / 2);
        analyzer.add(pcm.data() + at, frames);
    }
    return analyzer.finish();
}
static void musical_analysis_and_rendering() {
    auto outgoing = musical_signal(120, 16);
    auto incoming = musical_signal(123, 16);
    const auto a = profile(outgoing), b = profile(incoming);
    std::cerr << "Music profiles: " << a.bpm << "/" << a.confidence << " key=" << a.key << "/" << a.key_confidence
              << "; " << b.bpm << "/" << b.confidence << " key=" << b.key << "/" << b.key_confidence << '\n';
    CHECK(std::abs(a.bpm - 120) < 0.6 && a.confidence >= 0.78);
    CHECK(std::abs(b.bpm - 123) < 0.6 && b.confidence >= 0.78);
    CHECK(a.key == -1 && b.key == -1); // isolated triad is harmonically ambiguous
    CHECK(a.key_confidence < 0.6 && b.key_confidence < 0.6);
    CHECK(std::abs(a.first_beat - 0.12) < 0.03);
    CHECK(profile(std::vector<float>(48000 * 16 * 2)).confidence == 0);
    CHECK(profile(musical_signal(120, 16, 48000, 0.12, true)).confidence < 0.78);
    CHECK(auto_mix::harmonic_compatible(0, 9 + 12));
    CHECK(auto_mix::harmonic_compatible(0, 7));
    CHECK(!auto_mix::harmonic_compatible(0, 6));
    auto handoff = auto_mix::choose_handoff(a, b, 48000 * 16, 48000 * 5, 48000, 0.1);
    CHECK(handoff.matched && handoff.tempo >= 0.96 && handoff.tempo <= 1.04);
    CHECK(handoff.fade_frames <= 48000 * 5);
    auto known_key = a; known_key.key = 0;
    auto bad_key = b; bad_key.key = 6;
    CHECK(!auto_mix::choose_handoff(known_key, bad_key, 48000 * 16, 48000 * 5, 48000, 0.1).matched);
    auto bad_tempo = b; bad_tempo.bpm = 160;
    CHECK(!auto_mix::choose_handoff(a, bad_tempo, 48000 * 16, 48000 * 5, 48000, 0.1).matched);
    auto uncertain = b; uncertain.confidence = 0.5;
    CHECK(!auto_mix::choose_handoff(a, uncertain, 48000 * 16, 48000 * 5, 48000, 0.1).matched);
    save_signal("musical-in.wav", incoming);
    const auto prepared = auto_mix::prepare_intro("musical-in.wav", 48000, 2, handoff, a.period);
    CHECK(prepared.pcm.size() == static_cast<size_t>(handoff.fade_frames) * 2);
    CHECK(prepared.source_frames > 0 && prepared.source_frames < 48000 * 8);
    CHECK(std::all_of(prepared.pcm.begin(), prepared.pcm.end(), [](float x) { return std::isfinite(x) && std::abs(x) < 1.5; }));
    // The prepared segment must rejoin the raw source with matching endpoint.
    Decoder raw; CHECK(raw.open("musical-in.wav")); CHECK(raw.seek(prepared.source_frames - 1));
    float last[2]; CHECK(raw.decode(last, 1) == 1);
    CHECK(std::abs(last[1] - prepared.pcm.back()) < 1e-6);
    // Onsets remain near the aligned grid before the final recovery beat.
    for (int beat = 0; beat < 4; ++beat) {
        const double time = double(handoff.delay_frames) / 48000 + 0.12 / handoff.tempo + beat * a.period;
        double peak = 0;
        for (int frame = static_cast<int>((time - 0.035) * 48000); frame < (time + 0.035) * 48000; ++frame) {
            if (frame >= 0 && frame * 2 < static_cast<int>(prepared.pcm.size()))
                peak = std::max(peak, double(std::abs(prepared.pcm[frame * 2])));
        }
        CHECK(peak > 0.2);
    }
    // A rich, unambiguous pitch-class profile must resolve a major key.
    const std::array<double, 12> weights{6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88};
    std::vector<float> tonal(48000 * 8 * 2);
    for (int frame = 0; frame < 48000 * 8; ++frame) {
        double value = 0;
        for (int note = 0; note < 12; ++note)
            value += weights[note] * 0.005 * std::sin(frame * 6.28318530718 * 261.625565 * std::pow(2.0, note / 12.0) / 48000 + note);
        tonal[frame * 2] = tonal[frame * 2 + 1] = static_cast<float>(value);
    }
    const auto key_profile = profile(tonal);
    CHECK(key_profile.key == 0 && key_profile.key_confidence >= 0.6);

    // Cache invalidates when the same path is rewritten with a different song.
    const auto cached = auto_mix::analyze_region("musical-in.wav", 0, 48000 * 16);
    CHECK(std::abs(cached.bpm - 123) < 0.6);
    incoming = musical_signal(140, 17); save_signal("musical-in.wav", incoming);
    const auto changed = auto_mix::analyze_region("musical-in.wav", 0, 48000 * 16);
    CHECK(std::abs(changed.bpm - 140) < 0.6);
}
static void musical_engine_transition(bool disable_during_mix = false) {
    save_signal("musical-out.wav", musical_signal(120, 16));
    save_signal("musical-in.wav", musical_signal(123, 16));
    auto factory = std::make_shared<FakeFactory>(); factory->shared->frames = 256;
    std::atomic<bool> beat_matched{false}, started{false}; std::atomic<int> transitions{0};
    Logger::instance().set_callback([&](LogLevel, const std::string& message) {
        if (message.find("strategy=beat-matched") != std::string::npos) beat_matched = true;
        if (message.find("Crossfade started:") != std::string::npos) started = true;
    });
    {
        AudioEngine engine(factory);
        auto config = engine.transition_config(); config.crossfade_enabled = config.crossfade_auto = true;
        config.crossfade_ms = 5000; config.pause_fade_enabled = false;
        CHECK(engine.set_transition_config(config)); CHECK(engine.open("musical-out.wav"));
        CHECK(prepare_next(engine, "musical-in.wav")); CHECK(beat_matched);
        CHECK(engine.auto_mix_stem_request().fade_frames == 0); // Preserve prepared beat matching.
        // Seek before overlap: prepared audio must remain usable after rewind.
        CHECK(engine.seek(10000));
        engine.set_track_ended_callback([&](const std::string& reason, const std::string&) {
            if (reason == "transition") ++transitions;
        });
        CHECK(engine.play());
        const auto deadline = std::chrono::steady_clock::now() + 5s;
        if (disable_during_mix) {
            while (!started && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(2ms);
            CHECK(started);
            config.crossfade_enabled = config.crossfade_auto = config.gapless_enabled = false;
            CHECK(engine.set_transition_config(config));
        }
        while (transitions == 0 && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(2ms);
        CHECK(transitions == 1);
        CHECK(engine.position_ms() > 2000 && engine.position_ms() < 7000);
        engine.stop();
    }
    Logger::instance().set_callback({});
}


static void formatted_wave(const char* path, int rate, int channels, int bits, int leading_ms = 0) {
    const int frames = rate * 8, bytes = bits / 8;
    std::ofstream file(path, std::ios::binary);
    const auto word = [&](uint32_t value, int count) {
        for (int i = 0; i < count; ++i) file.put(static_cast<char>(value >> (i * 8)));
    };
    file.write("RIFF", 4); word(36 + frames * channels * bytes, 4); file.write("WAVEfmt ", 8);
    word(16, 4); word(1, 2); word(channels, 2); word(rate, 4); word(rate * channels * bytes, 4);
    word(channels * bytes, 2); word(bits, 2); file.write("data", 4); word(frames * channels * bytes, 4);
    for (int i = 0; i < frames; ++i) {
        const double value = i < rate * leading_ms / 1000 ? 0 : 0.2 * std::sin(i * 6.28318530718 * 440 / rate);
        const int32_t sample = static_cast<int32_t>(value * (bits == 24 ? 8388607 : 32767));
        for (int c = 0; c < channels; ++c) word(static_cast<uint32_t>(sample), bytes);
    }
}
static void normalized_decoder() {
    formatted_wave("normalized.wav", 44100, 1, 24);
    Decoder decoder; CHECK(decoder.open("normalized.wav", 48000, 2));
    CHECK(decoder.track_info().sample_rate == 48000 && decoder.track_info().channels == 2);
    CHECK(decoder.track_info().original_sample_rate == 44100 && decoder.track_info().original_channels == 1);
    std::vector<float> pcm(2048); int64_t frames = 0;
    while (true) {
        const int count = decoder.decode(pcm.data(), 1024); CHECK(count >= 0);
        if (!count) break;
        frames += count;
        CHECK(std::abs(decoder.position() - frames) <= 2);
        for (int i = 0; i < count; ++i) CHECK(std::abs(pcm[i * 2] - pcm[i * 2 + 1]) < 1e-6);
    }
    CHECK(std::abs(frames - 48000 * 8) <= 2);
    CHECK(decoder.seek(48000)); CHECK(decoder.decode(pcm.data(), 1024) == 1024);
    CHECK(std::abs(decoder.position() - 49024) <= 2);
}
static void cross_format_continuity(int from_rate, int to_rate, int to_channels, int to_bits, bool fixed = false) {
    formatted_wave("format-out.wav", from_rate, 2, 16);
    formatted_wave("format-in.wav", to_rate, to_channels, to_bits, fixed ? 0 : 1500);
    auto factory = std::make_shared<FakeFactory>(); factory->shared->frames = 256;
    AudioEngine engine(factory); std::atomic<int> transitions{0};
    auto config = engine.transition_config(); config.crossfade_enabled = true;
    config.crossfade_auto = !fixed; config.crossfade_ms = 3000; config.pause_fade_enabled = false;
    CHECK(engine.set_transition_config(config)); CHECK(engine.open("format-out.wav"));
    CHECK(prepare_next(engine, "format-in.wav")); CHECK(engine.seek(4500));
    engine.set_track_ended_callback([&](const std::string& reason, const std::string&) {
        if (reason == "transition") ++transitions;
    });
    CHECK(engine.play());
    const auto deadline = std::chrono::steady_clock::now() + 4s;
    while (transitions == 0 && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(2ms);
    CHECK(transitions == 1 && factory->shared->opens == 1);
    CHECK(engine.track_info().sample_rate == from_rate);
    CHECK(engine.position_ms() >= 500 && engine.position_ms() < 5000);
    CHECK(factory->shared->longest_silence < from_rate / 50); // no audible buffer gap
    CHECK(engine.seek(4000)); // seek continues in the normalized time base
    CHECK(engine.position_ms() == 4000);
    engine.stop();
}

static double tone_amplitude(const std::vector<float>& pcm, size_t start, int frames, double hz) {
    double real = 0, imag = 0;
    for (int i = 0; i < frames; ++i) {
        const double sample = pcm[start + i * 2];
        const double phase = 6.28318530718 * hz * i / 48000;
        real += sample * std::cos(phase); imag += sample * std::sin(phase);
    }
    return std::hypot(real, imag) * 2 / frames;
}
static void audible_overlap_regression() {
    wave("overlap-out.wav", 8, 0, 440);
    wave("overlap-in.wav", 16, 0, 1760);
    auto factory = std::make_shared<FakeFactory>();
    factory->shared->frames = 256; factory->shared->capture_output = true;
    std::atomic<int> transitions{0};
    {
        AudioEngine engine(factory);
        auto config = engine.transition_config(); config.crossfade_enabled = config.crossfade_auto = true;
        config.crossfade_ms = 5000; config.pause_fade_enabled = false;
        CHECK(engine.set_transition_config(config)); CHECK(engine.open("overlap-out.wav"));
        CHECK(prepare_next(engine, "overlap-in.wav")); CHECK(engine.seek(2000));
        engine.set_track_ended_callback([&](const std::string& reason, const std::string&) {
            if (reason == "transition") ++transitions;
        });
        CHECK(engine.play());
        const auto deadline = std::chrono::steady_clock::now() + 5s;
        while (transitions == 0 && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(2ms);
        if (transitions != 1)
            std::cerr << "Overlap timeout: position=" << engine.position_ms()
                      << "ms, rendered_frames=" << factory->shared->rendered_frames.load()
                      << ", state=" << static_cast<int>(engine.state()) << '\n';
        CHECK(transitions == 1); engine.stop();
    }
    const auto& pcm = factory->shared->captured;
    int concurrent_ms = 0, longest_ms = 0;
    constexpr int window = 4800;
    for (size_t at = 0; at + window * 2 <= pcm.size(); at += window * 2) {
        const bool both = tone_amplitude(pcm, at, window, 440) > 0.025 &&
            tone_amplitude(pcm, at, window, 1760) > 0.025;
        concurrent_ms = both ? concurrent_ms + 100 : 0;
        longest_ms = std::max(longest_ms, concurrent_ms);
    }
    CHECK(longest_ms >= 1000); // two simultaneous sources, not just gapless switching
    std::cout << "Audible simultaneous overlap=" << longest_ms << "ms\n";
    // Verify frequency routing state does not depend on decoder block size.
    std::vector<float> a(48000), b(48000), whole, chunks;
    for (size_t i = 0; i < a.size() / 2; ++i) {
        a[i * 2] = a[i * 2 + 1] = 0.2f * std::sin(i * 6.28318530718 * 90 / 48000);
        b[i * 2] = b[i * 2 + 1] = 0.2f * std::sin(i * 6.28318530718 * 3000 / 48000);
    }
    whole = chunks = a;
    auto_mix::StagedMixer first, second; first.reset(48000, 2); second.reset(48000, 2);
    first.process(whole.data(), b.data(), 24000, 2, 0, 24000, 0.8);
    for (int at = 0; at < 24000; at += 317)
        second.process(chunks.data() + at * 2, b.data() + at * 2, std::min(317, 24000 - at), 2, at, 24000, 0.8);
    CHECK(std::abs(whole.front() - a.front()) < 1e-6);
    CHECK(std::abs(whole.back() - b.back()) < 1e-6);
    for (size_t i = 0; i < whole.size(); ++i) CHECK(std::abs(whole[i] - chunks[i]) < 1e-6 && std::isfinite(whole[i]));
}


static void preserve_quiet_outro() {
    constexpr int rate = 48000;
    std::vector<float> pcm(rate * 10 * 2);
    for (int i = 0; i < rate * 10; ++i) {
        const bool loud = i < rate * 7;
        const double frequency = loud ? 220 : 660;
        const double level = loud ? 0.35 : 0.04;
        pcm[i * 2] = pcm[i * 2 + 1] = static_cast<float>(level * std::sin(i * frequency * 6.28318530718 / rate));
    }
    save_signal("quiet-outro.wav", pcm);
    wave("quiet-outro-next.wav", 12, 0, 1760);
    std::atomic<bool> tail_preserved{false};
    Logger::instance().set_callback([&](LogLevel, const std::string& message) {
        if (message.find("Auto crossfade plan:") != std::string::npos)
            tail_preserved = message.find(", end=10000ms") != std::string::npos;
    });
    {
        AudioEngine engine(std::make_shared<FakeFactory>());
        auto config = engine.transition_config();
        config.crossfade_enabled = config.crossfade_auto = true;
        config.crossfade_ms = 5000;
        CHECK(engine.set_transition_config(config));
        CHECK(engine.open("quiet-outro.wav"));
        CHECK(prepare_next(engine, "quiet-outro-next.wav"));
    }
    Logger::instance().set_callback({});
    CHECK(tail_preserved);
}

static void preserve_transition_bands() {
    // Measure each source against a full-band equal-power reference. A delayed
    // 220-2400Hz entrance used to suppress these components by over 10dB.
    constexpr int rate = 48000, frames = 9600, total = rate * 100;
    for (double frequency : {40.0, 80.0, 120.0, 250.0, 500.0, 1000.0, 2000.0, 3500.0}) {
        for (float progress : {0.12f, 0.35f, 0.42f, 0.58f, 0.65f, 0.88f}) {
            for (bool incoming : {false, true}) {
                const int offset = static_cast<int>(progress * total);
                std::vector<float> out(frames * 2, 0), in(frames * 2, 0), reference(frames * 2);
                for (int i = 0; i < frames; ++i) {
                    const float sample = static_cast<float>(0.2 * std::sin(i * 6.28318530718 * frequency / rate));
                    auto& source = incoming ? in : out;
                    source[i * 2] = source[i * 2 + 1] = sample;
                    const auto gain = auto_mix::gains(static_cast<float>(offset + i) / (total - 1), 0);
                    reference[i * 2] = reference[i * 2 + 1] = sample * (incoming ? gain.second : gain.first);
                }
                auto_mix::StagedMixer mixer; mixer.reset(rate, 2);
                mixer.process(out.data(), in.data(), frames, 2, offset, total, 1.0);
                // Ignore filter startup when measuring each source's envelope.
                const double actual = tone_amplitude(out, 4800, 4800, frequency);
                const double expected = tone_amplitude(reference, 4800, 4800, frequency);
                const double db = 20 * std::log10(actual / expected);
                CHECK(db > -2.0 && db < 2.0);
            }
        }
    }
}

static void real_playlist_regression(const char* manifest, const char* preview = nullptr, const char* stems = nullptr) {
    std::ifstream file(manifest);
    std::string outgoing, incoming;
    std::getline(file, outgoing); std::getline(file, incoming);
    CHECK(!outgoing.empty() && !incoming.empty());
    auto factory = std::make_shared<FakeFactory>(); factory->shared->frames = 256;
    factory->shared->capture_output = preview != nullptr;
    std::atomic<int> transitions{0};
    Logger::instance().set_callback([](LogLevel, const std::string& message) {
        if (message.find("Auto crossfade plan:") != std::string::npos ||
            message.find("Track transition:") != std::string::npos) std::cout << message << '\n';
    });
    {
        AudioEngine engine(factory);
        auto config = engine.transition_config(); config.crossfade_enabled = config.crossfade_auto = true;
        config.pause_fade_enabled = false; config.crossfade_ms = 5000;
        CHECK(engine.set_transition_config(config)); CHECK(engine.open(outgoing));
        CHECK(prepare_next(engine, incoming));
        if (stems) {
            std::ifstream stem_file(stems); std::string out_vocals, in_vocals;
            std::getline(stem_file, out_vocals); std::getline(stem_file, in_vocals);
            int64_t cue = -1, out_start = -1; stem_file >> cue >> out_start;
            const auto request = engine.auto_mix_stem_request();
            CHECK(engine.set_auto_mix_vocals(request.revision, out_vocals, in_vocals, cue, out_start));
        }
        engine.set_track_ended_callback([&](const std::string& reason, const std::string&) {
            if (reason == "transition") ++transitions;
        });
        CHECK(engine.seek(std::max(0.0, engine.duration_ms() - 18000)));
        CHECK(engine.play());
        const auto deadline = std::chrono::steady_clock::now() + 10s;
        while (transitions == 0 && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(2ms);
        CHECK(transitions == 1 && factory->shared->opens == 1);
        std::cout << "Real playlist: uninterrupted device, longest silent run="
            << factory->shared->longest_silence * 1000.0 / engine.track_info().sample_rate << "ms\n";
        if (preview) {
            std::this_thread::sleep_for(500ms);
            const int rate = engine.track_info().sample_rate, channels = engine.track_info().channels;
            engine.stop();
            const auto& pcm = factory->shared->captured;
            const size_t count = std::min<size_t>(pcm.size(), static_cast<size_t>(rate) * channels * 12);
            save_signal(preview, std::vector<float>(pcm.end() - count, pcm.end()), rate, channels);
        } else engine.stop();
    }
    Logger::instance().set_callback({});
}


static void write_stem_request(std::ostream& json, const AutoMixStemRequest& request) {
    json << "{\"id\":1,\"sourcePath\":" << std::quoted(request.source_path)
         << ",\"nextPath\":" << std::quoted(request.next_path)
         << ",\"revision\":" << request.revision << ",\"sampleRate\":" << request.sample_rate
         << ",\"outStartFrame\":" << request.out_start_frame << ",\"inStartFrame\":" << request.in_start_frame
         << ",\"vocalCue\":" << (request.vocal_cue ? "true" : "false")
         << ",\"fadeFrames\":" << request.fade_frames << ",\"channels\":" << request.channels << "}";
}

static void stem_request_file(const char* manifest, const char* output) {
    std::ifstream file(manifest); std::string outgoing, incoming;
    std::getline(file, outgoing); std::getline(file, incoming);
    AudioEngine engine(std::make_shared<FakeFactory>());
    auto config = engine.transition_config(); config.crossfade_enabled = config.crossfade_auto = true;
    config.crossfade_ms = 5000; CHECK(engine.set_transition_config(config));
    CHECK(engine.open(outgoing)); CHECK(prepare_next(engine, incoming));
    const auto request = engine.auto_mix_stem_request(); CHECK(request.fade_frames > 0);
    std::ofstream json(output);
    write_stem_request(json, request);
    engine.stop();
}

static void preview_original(const char* manifest, bool request_stems, bool fixed_timing = false) {
    std::ifstream file(manifest);
    std::string outgoing, incoming, output, outgoing_vocals, incoming_vocals;
    int max_ms = 0;
    CHECK(std::getline(file, outgoing) && std::getline(file, incoming) && std::getline(file, output));
    CHECK(file >> max_ms && max_ms >= 0 && max_ms <= 12000);
    file.ignore(std::numeric_limits<std::streamsize>::max(), '\n');
    const bool with_vocals = std::getline(file, outgoing_vocals) && !outgoing_vocals.empty();
    TransitionRenderDetails handoff{};
    std::atomic<bool> handed_off{false}, ended{false};
    auto factory = std::make_shared<FakeFactory>();
    factory->shared->frames = 256;
    AudioEngine engine(factory);
    auto config = engine.transition_config();
    config.crossfade_enabled = config.crossfade_auto = true;
    config.crossfade_ms = max_ms;
    config.pause_fade_enabled = false;
    engine.set_analysis_enabled(false);
    CHECK(engine.set_transition_config(config) && engine.open(outgoing));
    const auto info = engine.track_info();
    CHECK(!info.is_dsd && info.sample_rate >= 8000 && info.channels >= 1 && info.channels <= 2);
    CHECK(prepare_next(engine, incoming));

    if (request_stems) {
        write_stem_request(std::cout, engine.auto_mix_stem_request(fixed_timing));
        std::cout << '\n';
        return;
    }
    if (with_vocals) {
        int64_t cue = -1, outgoing_start = -1;
        int64_t expected_length = 0, expected_out = 0, expected_in = 0;
        CHECK(std::getline(file, incoming_vocals) && !incoming_vocals.empty());
        CHECK(file >> cue >> outgoing_start >> expected_length >> expected_out >> expected_in);
        const auto request = engine.auto_mix_stem_request(fixed_timing);
        CHECK(request.fade_frames == expected_length && request.out_start_frame == expected_out &&
            request.in_start_frame == expected_in);
        CHECK(engine.set_auto_mix_vocals(request.revision, outgoing_vocals, incoming_vocals, cue, outgoing_start, fixed_timing));
    }

    const int rate = info.sample_rate, channels = info.channels;
    const int64_t context = rate * 3LL;
    const int64_t seek_start = std::max<int64_t>(0, engine.planned_transition_start_frame() - context);
    const double seek_ms = static_cast<double>(seek_start) * 1000.0 / rate;
    engine.set_transition_rendered_callback([&](const TransitionRenderDetails& details) {
        handoff = details;
        handed_off.store(true, std::memory_order_release);
    });
    engine.set_track_ended_callback([&](const std::string& reason, const std::string&) {
        if (reason != "transition") ended.store(true, std::memory_order_release);
    });
    factory->shared->capture_output = true;
    factory->shared->hold_output = true;
    CHECK(engine.seek(seek_ms) && engine.play());
    // Wait for the playback decoder's initial fill before consuming the ring.
    const auto actual_seek = std::llround(engine.position_ms() * rate / 1000.0);
    std::this_thread::sleep_for(40ms);
    factory->shared->hold_output = false;
    const auto deadline = std::chrono::steady_clock::now() + 15s;
    while (std::chrono::steady_clock::now() < deadline && !ended.load()) {
        if (handed_off.load(std::memory_order_acquire)) {
            const auto wanted = handoff.outgoing_end_frame - actual_seek + std::min(context, handoff.incoming_frames_remaining);
            if (factory->shared->rendered_frames.load() >= wanted) break;
        }
        std::this_thread::sleep_for(2ms);
    }
    const auto stats = engine.audio_analysis_snapshot(false);
    engine.stop();
    CHECK(handed_off.load() && handoff.vocals == with_vocals && factory->shared->opens == 1);
    const auto length = handoff.outgoing_end_frame - actual_seek + std::min(context, handoff.incoming_frames_remaining);
    const auto start = handoff.outgoing_start_frame - actual_seek;
    const auto end = handoff.outgoing_end_frame - actual_seek;
    auto& pcm = factory->shared->captured;
    CHECK(start >= 0 && end >= start && static_cast<int64_t>(pcm.size() / channels) >= length);
    pcm.resize(static_cast<size_t>(length) * channels);
    save_signal(std::filesystem::u8path(output), pcm, rate, channels);
    const int64_t source_frames = std::llround(info.duration_ms * rate / 1000.0);
    std::cout << "{\"guardedFrames\":" << stats.clip_guard_limited_frames
        << ",\"maxReductionDb\":" << stats.clip_guard_reduction_db
        << ",\"transitionStartSeconds\":" << static_cast<double>(start) / rate
        << ",\"handoffSeconds\":" << static_cast<double>(end) / rate
        << ",\"seconds\":" << static_cast<double>(length) / rate
        << ",\"outgoingTrim\":" << static_cast<double>(std::max<int64_t>(0, source_frames - handoff.outgoing_end_frame)) / rate
        << ",\"incomingStart\":" << static_cast<double>(handoff.incoming_start_frame) / rate
        << ",\"mode\":\"" << (handoff.adaptive ? "auto" : end > start ? "fixed" : "gapless") << "\""
        << ",\"vocals\":" << (handoff.vocals ? "true" : "false") << "}\n";
}
static void vocal_protection_regression() {
    constexpr int rate = 48000, frames = rate * 5;
    std::vector<float> original(frames * 2), incoming(frames * 2), voice(frames * 2), no_voice(frames * 2, 0);
    for (int i = 0; i < frames; ++i) {
        const float v = 0.025f * std::sin(i * 6.28318530718 * 700 / rate);
        const float bed = 0.05f * std::sin(i * 6.28318530718 * 110 / rate);
        const float next = 0.3f * std::sin(i * 6.28318530718 * 1800 / rate);
        for (int c = 0; c < 2; ++c) { voice[i * 2 + c] = v; original[i * 2 + c] = bed + v; incoming[i * 2 + c] = next; }
    }
    auto baseline = original, protected_mix = original;
    auto_mix::StagedMixer staged; staged.reset(rate, 2);
    staged.process(baseline.data(), incoming.data(), frames, 2, 0, frames, 1);
    auto_mix::VocalMixer vocals; vocals.reset(rate);
    vocals.process(protected_mix.data(), incoming.data(), voice.data(), no_voice.data(), frames, 2, 0, frames);
    const size_t at = rate * 2 * 2;
    CHECK(tone_amplitude(protected_mix, at, 4800, 700) > tone_amplitude(baseline, at, 4800, 700) * 1.6);
    CHECK(tone_amplitude(protected_mix, at, 4800, 1800) < tone_amplitude(baseline, at, 4800, 1800) * 0.7);
    CHECK(std::abs(protected_mix.front() - original.front()) < 1e-6);
    CHECK(std::abs(protected_mix.back() - incoming.back()) < 1e-6);
    CHECK(std::all_of(protected_mix.begin(), protected_mix.end(), [](float x) { return std::isfinite(x); }));
    // A zero vocal estimate must reconstruct an ordinary equal-power mix.
    vocals.reset(rate); auto empty = original;
    vocals.process(empty.data(), incoming.data(), no_voice.data(), no_voice.data(), frames, 2, 0, frames);
    for (int frame = 0; frame < frames; frame += 719) {
        const auto gain = auto_mix::gains(float(frame) / (frames - 1), 0);
        CHECK(std::abs(empty[frame * 2] - original[frame * 2] * gain.first - incoming[frame * 2] * gain.second) < 1e-6);
    }
    // A barely audible tail voice must release the next bed; a relative-only
    // activity gate used to duck even separator leakage in a depleted fade.
    auto quiet_voice = voice, quiet_tail = voice;
    for (size_t i = 0; i < voice.size(); ++i) quiet_voice[i] = quiet_tail[i] = voice[i] * 0.02f;
    vocals.reset(rate);
    vocals.process(quiet_tail.data(), incoming.data(), quiet_voice.data(), no_voice.data(), frames, 2, 0, frames);
    CHECK(tone_amplitude(quiet_tail, at, 4800, 1800) > tone_amplitude(baseline, at, 4800, 1800) * 0.95);
    wave("vocal-request-out.wav", 8, 2, 700); wave("vocal-request-in.wav", 16, 0, 1800);
    auto factory = std::make_shared<FakeFactory>();
    AudioEngine engine(factory);
    auto config = engine.transition_config(); config.crossfade_auto = config.crossfade_enabled = true;
    config.vocal_cue_enabled = false;
    CHECK(engine.set_transition_config(config)); CHECK(engine.open("vocal-request-out.wav"));
    CHECK(prepare_next(engine, "vocal-request-in.wav"));
    auto request = engine.auto_mix_stem_request(); CHECK(request.fade_frames > 0 && !request.vocal_cue);
    CHECK(!engine.set_auto_mix_vocals(request.revision, "unused", "unused", request.in_start_frame + rate));
    config.vocal_cue_enabled = true;
    CHECK(engine.set_transition_config(config)); wait_for_mix_plan(engine); request = engine.auto_mix_stem_request(); CHECK(request.vocal_cue);
    const auto fixed = engine.auto_mix_stem_request(true);
    CHECK(!fixed.vocal_cue && fixed.out_start_frame == engine.planned_transition_start_frame());
    CHECK(!engine.set_auto_mix_vocals(fixed.revision, "unused", "unused",
        fixed.in_start_frame, fixed.out_start_frame - 1, true));
    CHECK(!engine.set_auto_mix_vocals(fixed.revision, "unused", "unused",
        fixed.in_start_frame + 1, fixed.out_start_frame, true));
    std::vector<float> silence(static_cast<size_t>(request.fade_frames) * request.channels, 0);
    save_signal("vocal-silent-stem.wav", silence, request.sample_rate, request.channels);
    CHECK(!engine.set_auto_mix_vocals(request.revision + 1, "vocal-silent-stem.wav", "vocal-silent-stem.wav"));
    CHECK(!engine.set_auto_mix_vocals(request.revision, "vocal-silent-stem.wav", "vocal-silent-stem.wav", rate, request.out_start_frame + 1));
    CHECK(engine.set_auto_mix_vocals(request.revision, "vocal-silent-stem.wav", "vocal-silent-stem.wav", rate));
    CHECK(!engine.set_auto_mix_vocals(request.revision, "vocal-silent-stem.wav", "vocal-silent-stem.wav"));
    CHECK(engine.seek(7800)); // late attachment must never rewrite a live overlap
    CHECK(engine.auto_mix_stem_request().fade_frames == 0);
    std::atomic<int> transitioned{0}; factory->shared->frames = 256;
    engine.set_track_ended_callback([&](const std::string& reason, const std::string&) { if (reason == "transition") ++transitioned; });
    CHECK(engine.play());
    const auto deadline = std::chrono::steady_clock::now() + 3s;
    while (!transitioned && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(2ms);
    CHECK(transitioned == 1 && engine.position_ms() > 4000); // cue + full overlap offset
    engine.stop();
}

static void background_plan_and_cache_regression() {
    wave("async-out.wav", 10, 1, 440);
    wave("async-old.wav", 12, 0, 660);
    wave("async-middle.wav", 12, 0, 880);
    wave("async-new.wav", 12, 0, 1100);
    std::atomic<bool> entered{false}, release{false}, block_next{true};
    std::atomic<int> analyses{0}, hits{0};
    Logger::instance().set_callback([&](LogLevel, const std::string& message) {
        if (message.find("Auto crossfade plan cache hit") != std::string::npos) ++hits;
        if (message.find("Auto crossfade analysis started") == std::string::npos) return;
        ++analyses;
        if (!block_next.exchange(false)) return;
        entered = true;
        const auto deadline = std::chrono::steady_clock::now() + 5s;
        while (!release && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(1ms);
    });
    {
        AudioEngine engine(std::make_shared<FakeFactory>());
        auto config = engine.transition_config();
        config.crossfade_enabled = config.crossfade_auto = true;
        CHECK(engine.set_transition_config(config)); CHECK(engine.open("async-out.wav"));
        // The analysis is deliberately blocked. Control calls must still return,
        // and only the newest pending target should be analyzed afterwards.
        CHECK(engine.set_next_track("async-old.wav"));
        const auto deadline = std::chrono::steady_clock::now() + 2s;
        while (!entered && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(1ms);
        CHECK(entered && engine.auto_mix_preparing());
        CHECK(engine.set_next_track("async-middle.wav"));
        CHECK(engine.set_next_track("async-new.wav"));
        release = true;
        wait_for_mix_plan(engine);
        CHECK(engine.auto_mix_stem_request().next_path == "async-new.wav");
        CHECK(analyses == 2);
        CHECK(prepare_next(engine, ""));
        CHECK(prepare_next(engine, "async-new.wav"));
        CHECK(hits == 1 && analyses == 2);
        CHECK(prepare_next(engine, ""));
        wave("async-new.wav", 13, 0, 1320);
        CHECK(prepare_next(engine, "async-new.wav"));
        CHECK(hits == 1 && analyses == 3); // Source identity changed: recompute.
        CHECK(prepare_next(engine, ""));
        wave("async-out.wav", 11, 1, 440);
        entered = release = false; block_next = true;
        CHECK(engine.set_next_track("async-new.wav"));
        const auto stopping_deadline = std::chrono::steady_clock::now() + 2s;
        while (!entered && std::chrono::steady_clock::now() < stopping_deadline) std::this_thread::sleep_for(1ms);
        CHECK(entered);
        CHECK(engine.stop()); CHECK(!engine.auto_mix_preparing());
        CHECK(engine.auto_mix_stem_request().fade_frames == 0);
        release = true; // Destruction joins the cancelled worker safely.
    }
    Logger::instance().set_callback({});
}

static void playback_speed_mix_regression() {
    wave("speed-out.wav", 8, 1, 440);
    wave("speed-in.wav", 10, 0, 660);
    const auto has_crossfade = [](const AudioChainStatus& status) {
        return std::find(status.active_nodes.begin(), status.active_nodes.end(), "Crossfade") != status.active_nodes.end();
    };
    {
        AudioEngine engine(std::make_shared<FakeFactory>());
        auto config = engine.transition_config();
        config.crossfade_enabled = config.crossfade_auto = true;
        CHECK(engine.set_transition_config(config)); CHECK(engine.open("speed-out.wav"));
        CHECK(prepare_next(engine, "speed-in.wav"));
        const auto request = engine.auto_mix_stem_request(); CHECK(request.fade_frames > 0);
        CHECK(engine.set_playback_speed_config({true, 1.5f}));
        CHECK(!has_crossfade(engine.audio_chain_status()));
        CHECK(!engine.auto_mix_preparing() && engine.auto_mix_stem_request().fade_frames == 0);
        CHECK(!engine.set_auto_mix_vocals(request.revision, "unused", "unused"));
        CHECK(engine.set_transition_config(config)); // Cannot re-enable the effective mix at speed.
        CHECK(!engine.auto_mix_preparing() && !has_crossfade(engine.audio_chain_status()));
        CHECK(engine.transition_config().crossfade_enabled && engine.transition_config().crossfade_auto);
        CHECK(engine.set_playback_speed_config({false, 1.5f})); wait_for_mix_plan(engine);
        CHECK(has_crossfade(engine.audio_chain_status()) && engine.auto_mix_stem_request().fade_frames > 0);
        CHECK(engine.set_playback_speed_config({true, 1.0f}));
        CHECK(has_crossfade(engine.audio_chain_status()));
    }
    for (bool adaptive : {false, true}) for (bool change_during_mix : {false, true}) {
        std::atomic<int> starts{0};
        std::atomic<bool> gapless{false};
        Logger::instance().set_callback([&](LogLevel, const std::string& message) {
            if (message.find("Crossfade started:") != std::string::npos) ++starts;
            if (message.find("Track transition:") != std::string::npos &&
                message.find("mode=gapless") != std::string::npos &&
                message.find("incomingConsumed=0ms") != std::string::npos) gapless = true;
        });
        {
            AudioEngine engine(std::make_shared<FakeFactory>());
            const float speed = adaptive ? 0.75f : 1.5f;
            if (!change_during_mix) CHECK(engine.set_playback_speed_config({true, speed}));
            auto config = engine.transition_config();
            config.crossfade_enabled = true; config.crossfade_auto = adaptive; config.pause_fade_enabled = false;
            CHECK(engine.set_transition_config(config)); CHECK(engine.open("speed-out.wav"));
            CHECK(engine.seek(6000)); CHECK(prepare_next(engine, "speed-in.wav")); CHECK(engine.play());
            const auto deadline = std::chrono::steady_clock::now() + 5s;
            if (change_during_mix) {
                while (!starts && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(1ms);
                CHECK(starts == 1);
                CHECK(engine.set_playback_speed_config({true, speed}));
            }
            while (!gapless && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(2ms);
            CHECK(gapless); CHECK(starts == (change_during_mix ? 1 : 0));
            CHECK(!has_crossfade(engine.audio_chain_status()));
            CHECK(engine.transition_config().crossfade_enabled);
            CHECK(engine.stop());
        }
        Logger::instance().set_callback({});
    }
}

int main(int argc, char** argv) {
    try {
        if (argc == 3 && std::string(argv[1]) == "--preview-plan") { preview_plan_file(argv[2]); return 0; }
        if (argc == 3 && std::string(argv[1]) == "--preview-original") { preview_original(argv[2], false); return 0; }
        if (argc == 3 && std::string(argv[1]) == "--request-original-stems") { preview_original(argv[2], true); return 0; }
        if (argc == 3 && std::string(argv[1]) == "--preview-original-fixed") { preview_original(argv[2], false, true); return 0; }
        if (argc == 3 && std::string(argv[1]) == "--request-original-stems-fixed") { preview_original(argv[2], true, true); return 0; }
        if (argc == 4 && std::string(argv[1]) == "--stem-request") { stem_request_file(argv[2], argv[3]); return 0; }
        if (argc >= 2) { real_playlist_regression(argv[1], argc >= 3 ? argv[2] : nullptr, argc >= 4 ? argv[3] : nullptr); return 0; }
        // Single-frame previews and constant envelopes must never read past
        // the gain array, and must retain the first envelope point.
        for (const int frames : {1, 2, 8}) {
            std::vector<float> outgoing(frames, 0.25f), incoming(frames, 0.75f);
            auto_mix::render_transition(outgoing.data(), incoming.data(), frames, 1, 44100,
                {{1.0f, 0.0f, 1.0f, 1.0f}});
            for (float sample : outgoing) CHECK(std::abs(sample - 0.25f) < 1e-6f);
        }
        {
            float outgoing = 0.25f, incoming = 0.75f;
            auto_mix::render_transition(&outgoing, &incoming, 1, 1, 44100,
                {{1.0f, 0.0f, 1.0f, 1.0f}, {0.0f, 1.0f, 1.0f, 1.0f}});
            CHECK(std::abs(outgoing - 0.25f) < 1e-6f);
        }
        playback_speed_mix_regression();
        background_plan_and_cache_regression();
        vocal_protection_regression();
        preserve_quiet_outro();
        preserve_transition_bands();
        audible_overlap_regression();
        normalized_decoder();
        cross_format_continuity(48000, 44100, 1, 24);
        cross_format_continuity(44100, 48000, 2, 24);
        cross_format_continuity(48000, 48000, 2, 24, true);
        descriptors_and_envelopes();
        musical_analysis_and_rendering();
        musical_engine_transition();
        musical_engine_transition(true);
        skip_long_tail(20, false);
        skip_long_tail(70, false); // entire initial scan is silent
        skip_long_tail(20, true, 12000, 5000, 6, true); // already inside silence
        skip_long_tail(20, true); // late preparation must retain trimming
        skip_long_tail(20, false, 15); // quiet recording, about -70 dBFS
        skip_long_tail(20, false, 12000, 5000, 1); // very short incoming track
        skip_long_tail(20, false, 12000, 100); // respect small user maximum
    } catch (const std::exception& error) {
        Logger::instance().set_callback({});
        std::cerr << error.what() << '\n'; return 1;
    }
    std::cout << "Auto Mix: long/quiet tails, late queue, descriptors and envelopes passed\n";
}

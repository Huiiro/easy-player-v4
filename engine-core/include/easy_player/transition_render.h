#pragma once

#include <array>
#include <cmath>
#include <cstddef>
#include <vector>

namespace auto_mix {

// Full-band gains followed by a multiplier for each source's bass band.
using TransitionGains = std::array<float, 4>;

inline void render_transition(float* outgoing, const float* incoming, int frames, int channels,
        int rate, const std::vector<TransitionGains>& envelope) {
    if (envelope.empty() || frames <= 0 || channels <= 0 || rate <= 0) return;
    const float alpha = static_cast<float>(1 - std::exp(-6.283185307179586 * 110 / rate));
    std::vector<float> out_bass(channels), in_bass(channels);
    const auto last_point = envelope.size() - 1;
    for (int frame = 0; frame < frames; ++frame) {
        const double position = frames > 1 ? static_cast<double>(frame) * last_point / (frames - 1) : 1.0;
        const auto point = static_cast<std::size_t>(position);
        const auto next = point < last_point ? point + 1 : point;
        const auto fraction = static_cast<float>(position - point);
        TransitionGains gains;
        for (std::size_t i = 0; i < gains.size(); ++i)
            gains[i] = envelope[point][i] + fraction * (envelope[next][i] - envelope[point][i]);
        for (int channel = 0; channel < channels; ++channel) {
            const std::size_t at = static_cast<std::size_t>(frame) * channels + channel;
            const float a = outgoing[at], b = incoming[at];
            out_bass[channel] += alpha * (a - out_bass[channel]);
            in_bass[channel] += alpha * (b - in_bass[channel]);
            outgoing[at] = gains[0] * (a + (gains[2] - 1) * out_bass[channel]) +
                gains[1] * (b + (gains[3] - 1) * in_bass[channel]);
        }
    }
}

} // namespace auto_mix

#include <windows.h>
#include <dwmapi.h>
#include <napi.h>
#include <cstring>

namespace {
HWND ownedWindow(const Napi::Value& value) {
    if (!value.IsBuffer()) return nullptr;
    const auto buffer = value.As<Napi::Buffer<unsigned char>>();
    if (buffer.Length() != sizeof(HWND)) return nullptr;
    HWND window{};
    std::memcpy(&window, buffer.Data(), sizeof(window));
    DWORD pid{};
    GetWindowThreadProcessId(window, &pid);
    return pid == GetCurrentProcessId() && IsWindow(window) ? window : nullptr;
}

Napi::Value configurePreview(const Napi::CallbackInfo& args) {
    const HWND window = args.Length() == 2 ? ownedWindow(args[0]) : nullptr;
    if (!window || !args[1].IsBoolean()) return Napi::Boolean::New(args.Env(), false);
    const BOOL enabled = args[1].As<Napi::Boolean>().Value();
    auto set = [window](DWORD attribute, BOOL value) {
        return SUCCEEDED(DwmSetWindowAttribute(window, attribute, &value, sizeof(value)));
    };
    const bool hasBitmap = set(DWMWA_HAS_ICONIC_BITMAP, enabled);
    const bool forced = set(DWMWA_FORCE_ICONIC_REPRESENTATION, enabled);
    if (enabled && (!forced || !hasBitmap)) {
        set(DWMWA_FORCE_ICONIC_REPRESENTATION, FALSE);
        set(DWMWA_HAS_ICONIC_BITMAP, FALSE);
    }
    DwmInvalidateIconicBitmaps(window);
    return Napi::Boolean::New(args.Env(), forced && hasBitmap);
}

Napi::Value drawPreview(const Napi::CallbackInfo& args) {
    auto result = [&args](bool success) { return Napi::Boolean::New(args.Env(), success); };
    const HWND window = args.Length() == 5 ? ownedWindow(args[0]) : nullptr;
    if (!window || !args[1].IsBuffer() || !args[2].IsNumber()
        || !args[3].IsNumber() || !args[4].IsBoolean()) return result(false);

    const int width = args[2].As<Napi::Number>().Int32Value();
    const int height = args[3].As<Napi::Number>().Int32Value();
    if (width < 1 || height < 1 || width > 4096 || height > 4096) return result(false);

    const auto pixels = args[1].As<Napi::Buffer<unsigned char>>();
    if (pixels.Length() != static_cast<size_t>(width) * height * 4) return result(false);

    BITMAPINFO info{};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;

    void* bitmapPixels{};
    const HBITMAP bitmap = CreateDIBSection(nullptr, &info, DIB_RGB_COLORS, &bitmapPixels, nullptr, 0);
    if (!bitmap) return result(false);
    std::memcpy(bitmapPixels, pixels.Data(), pixels.Length());
    const bool live = args[4].As<Napi::Boolean>().Value();
    const HRESULT status = live ? DwmSetIconicLivePreviewBitmap(window, bitmap, nullptr, 0)
                                : DwmSetIconicThumbnail(window, bitmap, 0);
    DeleteObject(bitmap);
    return result(SUCCEEDED(status));
}

Napi::Object init(Napi::Env env, Napi::Object exports) {
    exports.Set("configureWindowPreview", Napi::Function::New(env, configurePreview));
    exports.Set("drawWindowPreview", Napi::Function::New(env, drawPreview));
    return exports;
}
}

NODE_API_MODULE(easy_player_window_preview, init)

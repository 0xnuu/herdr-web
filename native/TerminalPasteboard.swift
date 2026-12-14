import AppKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

private let allowedFormats: [String: (format: String, ext: String, mime: String)] = [
    "public.png": ("png", "png", "image/png"),
    "public.jpeg": ("jpeg", "jpg", "image/jpeg"),
    "com.compuserve.gif": ("gif", "gif", "image/gif"),
    "org.webmproject.webp": ("webp", "webp", "image/webp"),
    "public.tiff": ("tiff", "tiff", "image/tiff"),
    "public.heic": ("heic", "heic", "image/heic"),
    "public.heif": ("heif", "heif", "image/heif"),
]

private func emit(_ payload: [String: Any], status: Int32 = 0) -> Never {
    let data = try! JSONSerialization.data(withJSONObject: payload, options: [])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0a]))
    exit(status)
}

private func fail(_ message: String, status: Int = 415) -> Never {
    emit(["ok": false, "error": message, "status": status], status: 1)
}

private struct Inspection {
    let format: String
    let ext: String
    let mime: String
    let width: Int
    let height: Int
}

private func inspect(_ path: String) -> Inspection {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          CGImageSourceGetCount(source) > 0,
          let rawType = CGImageSourceGetType(source) as String?,
          let descriptor = allowedFormats[rawType],
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let widthNumber = properties[kCGImagePropertyPixelWidth] as? NSNumber,
          let heightNumber = properties[kCGImagePropertyPixelHeight] as? NSNumber else {
        fail("invalid or unsupported image content")
    }
    let width = widthNumber.intValue
    let height = heightNumber.intValue
    guard width > 0, height > 0, width <= 40_000, height <= 40_000,
          Int64(width) * Int64(height) <= 100_000_000 else {
        fail("image dimensions too large")
    }
    guard CGImageSourceCreateImageAtIndex(source, 0, nil) != nil else {
        fail("image decode failed")
    }
    return Inspection(
        format: descriptor.format,
        ext: descriptor.ext,
        mime: descriptor.mime,
        width: width,
        height: height
    )
}

private func hasImageType(_ pasteboard: NSPasteboard) -> Bool {
    return (pasteboard.types ?? []).contains { type in
        guard let uti = UTType(type.rawValue) else { return false }
        return uti.conforms(to: .image)
    }
}

private func restoreTextBase64(_ pasteboard: NSPasteboard) -> String {
    if hasImageType(pasteboard) { return "" }
    guard let text = pasteboard.string(forType: .string),
          let data = text.data(using: .utf8) else { return "" }
    return data.base64EncodedString()
}

private func prepare(_ path: String) -> Never {
    _ = inspect(path)
    guard let image = NSImage(contentsOfFile: path), image.isValid else {
        fail("image decode failed")
    }
    let pasteboard = NSPasteboard.general
    let restore = restoreTextBase64(pasteboard)
    pasteboard.clearContents()
    guard pasteboard.writeObjects([image]) else {
        fail("failed to prepare pasteboard", status: 503)
    }
    emit([
        "ok": true,
        "change_count": pasteboard.changeCount,
        "restore_text_b64": restore,
    ])
}

private func clear(_ expected: Int) -> Never {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    var restoreBase64 = ""
    if !input.isEmpty,
       let object = try? JSONSerialization.jsonObject(with: input) as? [String: Any] {
        restoreBase64 = object["restore_text_b64"] as? String ?? ""
    }
    let pasteboard = NSPasteboard.general
    guard pasteboard.changeCount == expected else {
        emit(["ok": true, "cleared": false, "change_count": pasteboard.changeCount])
    }
    pasteboard.clearContents()
    if !restoreBase64.isEmpty,
       let data = Data(base64Encoded: restoreBase64),
       let text = String(data: data, encoding: .utf8) {
        _ = pasteboard.setString(text, forType: .string)
    }
    emit(["ok": true, "cleared": true, "change_count": pasteboard.changeCount])
}

private func status() -> Never {
    let pasteboard = NSPasteboard.general
    emit([
        "ok": true,
        "change_count": pasteboard.changeCount,
        "has_image": hasImageType(pasteboard),
    ])
}

let arguments = CommandLine.arguments
guard arguments.count >= 2 else {
    fail("usage: terminal-pasteboard status | inspect|prepare <path> | clear <changeCount>", status: 400)
}

if arguments[1] == "status" {
    status()
}

guard arguments.count >= 3 else {
    fail("missing command argument", status: 400)
}

switch arguments[1] {
case "inspect":
    let result = inspect(arguments[2])
    emit([
        "ok": true,
        "format": result.format,
        "extension": result.ext,
        "mime": result.mime,
        "width": result.width,
        "height": result.height,
    ])
case "prepare":
    prepare(arguments[2])
case "clear":
    guard let expected = Int(arguments[2]) else { fail("invalid changeCount", status: 400) }
    clear(expected)
default:
    fail("unknown command", status: 400)
}

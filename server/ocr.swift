import Foundation
import Vision
import AppKit

// 用法: ocr <imagePath>  输出 JSON: {"ok":true,"text":"..."} 或 {"ok":false,"error":"..."}
let args = CommandLine.arguments
guard args.count > 1 else {
    print("{\"ok\":false,\"error\":\"no image path\"}")
    exit(1)
}
let path = args[1]
guard let img = NSImage(contentsOfFile: path),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    print("{\"ok\":false,\"error\":\"load image failed\"}")
    exit(1)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "en-US"]
request.usesLanguageCorrection = true
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
do {
    try handler.perform([request])
    var lines: [String] = []
    if let obs = request.results {
        for o in obs {
            if let top = o.topCandidates(1).first { lines.append(top.string) }
        }
    }
    let text = lines.joined(separator: "\n")
    let obj: [String: Any] = ["ok": true, "text": text]
    let data = try JSONSerialization.data(withJSONObject: obj, options: [])
    print(String(data: data, encoding: .utf8)!)
} catch {
    print("{\"ok\":false,\"error\":\"\(error)\"}")
}

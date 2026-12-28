// Forever AI Companion for macOS: small native CLI helper bundled inside the
// Electron app (Contents/Resources/ForeverAICompanionHelper) for macOS-only
// APIs that Electron does not expose directly:
//   --capture <height> [--whole-screen] [--no-prompt]  reads the addon's strip via ScreenCaptureKit
//   --voices                       lists AVSpeechSynthesizer voices (JSON)
//   --refresh-voices               tells macOS the silent voice extension changed
//   --screen-access check|request  Screen Recording permission
//   --say <text>                   speaks with the silent voice (diagnostics)
import AppKit
import AVFoundation
import CoreMedia
import ScreenCaptureKit

func out(_ s: String) {
    FileHandle.standardOutput.write(Data((s + "\n").utf8))
}

// MARK: - Small tasks for the app

func listVoices() -> Never {
    let list = AVSpeechSynthesisVoice.speechVoices().map { ["name": $0.name, "id": $0.identifier, "lang": $0.language] }
    let data = (try? JSONSerialization.data(withJSONObject: list)) ?? Data("[]".utf8)
    FileHandle.standardOutput.write(data)
    out("")
    exit(0)
}

func screenAccess(_ mode: String) -> Never {
    var granted = CGPreflightScreenCaptureAccess()
    if !granted && mode == "request" { granted = CGRequestScreenCaptureAccess() }
    out(granted ? "granted" : "denied")
    exit(0)
}

final class SayDelegate: NSObject, AVSpeechSynthesizerDelegate {
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) { out("finished"); exit(0) }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) { out("cancelled"); exit(1) }
}

func say(_ text: String) -> Never {
    guard let voice = AVSpeechSynthesisVoice.speechVoices().first(where: { $0.name.hasPrefix("ForeverAICompanion") }) else {
        out("no-voice")
        exit(2)
    }
    let synth = AVSpeechSynthesizer()
    let delegate = SayDelegate()
    synth.delegate = delegate
    let u = AVSpeechUtterance(string: text)
    u.voice = voice
    u.volume = 0
    synth.speak(u)
    RunLoop.main.run(until: Date().addingTimeInterval(20))
    out("timeout")
    exit(1)
}

// MARK: - Reading the strip from the WoW window

// Prints "FRAME <seq> <attempt> <width> <height> <base64 RGB>" for each sighting
// of the addon's strip (up to 3 grabs per appearance), like the Windows reader
// (src/screen-reader.js). Captured with ScreenCaptureKit so it reads the game
// even when other windows cover it.
final class StripReader: NSObject, SCStreamOutput, SCStreamDelegate {
    let captureHeight: Int
    let wholeScreen: Bool
    let searchRows = 90
    var stream: SCStream?
    var target: (id: UInt32, w: CGFloat, h: CGFloat)?
    var seq = 0
    var tries = 0
    var visible = false
    let queue = DispatchQueue(label: "faic.capture")
    let outQueue = DispatchQueue(label: "faic.out")

    init(captureHeight: Int, wholeScreen: Bool) {
        self.captureHeight = captureHeight
        self.wholeScreen = wholeScreen
    }

    func start() {
        out("READY")
        find()
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.find() }
    }

    func scale(for frame: CGRect) -> CGFloat {
        let mainH = NSScreen.screens.first?.frame.height ?? 0
        let flipped = CGRect(x: frame.minX, y: mainH - frame.maxY, width: frame.width, height: frame.height)
        let screens = NSScreen.screens.filter { $0.frame.intersects(flipped) }
        return screens.map { $0.backingScaleFactor }.max() ?? NSScreen.main?.backingScaleFactor ?? 2
    }

    func find() {
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { [weak self] content, error in
            guard let self else { return }
            guard let content else {
                if let e = error as NSError?, e.code == -3801 {
                    out("NOPERM")
                    exit(3)
                }
                FileHandle.standardError.write(Data("capture: \(error?.localizedDescription ?? "no content")\n".utf8))
                return
            }
            let filter: SCContentFilter
            let frame: CGRect
            let id: UInt32
            if self.wholeScreen {
                guard let d = content.displays.first else { return }
                filter = SCContentFilter(display: d, excludingWindows: [])
                frame = d.frame
                id = d.displayID
            } else {
                let wow = content.windows.filter {
                    let bundle = $0.owningApplication?.bundleIdentifier ?? ""
                    let name = $0.owningApplication?.applicationName ?? ""
                    return (bundle == "com.blizzard.worldofwarcraft" || name.hasPrefix("World of Warcraft"))
                        && $0.windowLayer == 0 && $0.frame.width >= 200 && $0.frame.height >= 100
                }.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
                guard let w = wow else {
                    self.stop()
                    return
                }
                filter = SCContentFilter(desktopIndependentWindow: w)
                frame = w.frame
                id = w.windowID
            }
            if let t = self.target, t.id == id, t.w == frame.width, t.h == frame.height, self.stream != nil { return }
            self.stop()
            let s = self.scale(for: frame)
            let bandPoints = min(frame.height, CGFloat(self.captureHeight + self.searchRows) / s)
            let cfg = SCStreamConfiguration()
            cfg.sourceRect = CGRect(x: 0, y: 0, width: frame.width, height: bandPoints)
            cfg.width = Int((frame.width * s).rounded())
            cfg.height = Int((bandPoints * s).rounded())
            cfg.pixelFormat = kCVPixelFormatType_32BGRA
            cfg.showsCursor = false
            cfg.queueDepth = 4
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 40)
            let stream = SCStream(filter: filter, configuration: cfg, delegate: self)
            do {
                try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.queue)
            } catch {
                FileHandle.standardError.write(Data("capture: \(error.localizedDescription)\n".utf8))
                return
            }
            self.stream = stream
            self.target = (id, frame.width, frame.height)
            stream.startCapture { err in
                if let err {
                    FileHandle.standardError.write(Data("capture: \(err.localizedDescription)\n".utf8))
                    self.stream = nil
                    self.target = nil
                }
            }
        }
    }

    func stop() {
        stream?.stopCapture { _ in }
        stream = nil
        target = nil
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        FileHandle.standardError.write(Data("capture stopped: \(error.localizedDescription)\n".utf8))
        DispatchQueue.main.async { self.stream = nil; self.target = nil }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sb.isValid, let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        if let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let raw = atts.first?[.status] as? Int, let status = SCFrameStatus(rawValue: raw), status != .complete { return }
        CVPixelBufferLockBaseAddress(pb, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
        let w = CVPixelBufferGetWidth(pb)
        let h = CVPixelBufferGetHeight(pb)
        let stride = CVPixelBufferGetBytesPerRow(pb)
        let px = base.assumingMemoryBound(to: UInt8.self)
        if w < 40 || h < 9 { return }
        var top = -1
        for y0 in 0...max(0, min(searchRows, h - 9)) where marker(px, stride, y0) {
            top = y0
            break
        }
        if top < 0 {
            visible = false
            return
        }
        if !visible { visible = true; seq += 1; tries = 0 }
        if tries >= 3 { return }
        tries += 1
        let rows = min(captureHeight, h - top)
        var rgb = Data(count: w * rows * 3)
        rgb.withUnsafeMutableBytes { (dst: UnsafeMutableRawBufferPointer) in
            let d = dst.bindMemory(to: UInt8.self)
            for r in 0..<rows {
                let src = px + (top + r) * stride
                for c in 0..<w {
                    let s = c * 4, o = (r * w + c) * 3
                    d[o] = src[s + 2]; d[o + 1] = src[s + 1]; d[o + 2] = src[s]
                }
            }
        }
        let line = "FRAME \(seq) \(tries) \(w) \(rows) \(rgb.base64EncodedString())"
        outQueue.async { out(line) }
    }

    @inline(__always) func lum(_ p: UnsafePointer<UInt8>, _ stride: Int, _ x: Int, _ y: Int) -> Int {
        let i = y * stride + x * 4
        return (Int(p[i]) + Int(p[i + 1]) + Int(p[i + 2])) / 3
    }
    @inline(__always) func gray(_ p: UnsafePointer<UInt8>, _ stride: Int, _ x: Int, _ y: Int) -> Bool {
        let i = y * stride + x * 4
        return abs(Int(p[i]) - Int(p[i + 1])) < 12 && abs(Int(p[i + 1]) - Int(p[i + 2])) < 12
    }

    func marker(_ p: UnsafePointer<UInt8>, _ stride: Int, _ y0: Int) -> Bool {
        let white = lum(p, stride, 1, y0 + 1)
        if white < 60 || !gray(p, stride, 1, y0 + 1) { return false }
        for i in 0..<8 {
            let x = i * 3 + 1
            let v = lum(p, stride, x, y0 + 1)
            if i % 2 == 0 {
                if abs(v - white) > white / 4 || !gray(p, stride, x, y0 + 1) { return false }
            } else if v > white / 4 { return false }
        }
        var prev = -1
        for k in 1...4 {
            let x = k * 3 + 1
            if !gray(p, stride, x, y0 + 4) { return false }
            let v = lum(p, stride, x, y0 + 4)
            if k > 1 && v < prev + white / 6 { return false }
            prev = v
        }
        return true
    }
}

func capture(_ args: [String]) -> Never {
    let height = Int(args.first ?? "") ?? 160
    if args.contains("--no-prompt") && !CGPreflightScreenCaptureAccess() {
        out("NOPERM")
        exit(3)
    }
    _ = NSApplication.shared
    let reader = StripReader(captureHeight: height, wholeScreen: args.contains("--whole-screen"))
    reader.start()
    DispatchQueue.global().async {
        while true {
            let d = FileHandle.standardInput.availableData
            if d.isEmpty { exit(0) }
        }
    }
    RunLoop.main.run()
    exit(0)
}

// MARK: - Entry point

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
case "--voices": listVoices()
case "--refresh-voices":
    AVSpeechSynthesisProviderVoice.updateSpeechVoices()
    out("ok")
    exit(0)
case "--screen-access": screenAccess(args.count > 1 ? args[1] : "check")
case "--say": say(args.dropFirst().joined(separator: " "))
case "--capture": capture(Array(args.dropFirst()))
default:
    FileHandle.standardError.write(Data("usage: ForeverAICompanionHelper --capture|--voices|--refresh-voices|--screen-access|--say\n".utf8))
    exit(2)
}

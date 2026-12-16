import Foundation
import Testing

import HelperCore
@testable import HelperRecording

final class FakeKeyTap: KeyTapping, @unchecked Sendable {
  let lock = NSLock()
  var key: DictationKey?
  var capturing = false
  let onAction: @Sendable (KeyAction) -> Void
  init(onAction: @escaping @Sendable (KeyAction) -> Void) { self.onAction = onAction }
  func configure(_ key: DictationKey?) { lock.withLock { self.key = key } }
  func setCapturing(_ capturing: Bool) { lock.withLock { self.capturing = capturing } }
  var status: KeyTapStatus { lock.withLock { key == nil ? .off : .live } }
}

final class DictationRig: @unchecked Sendable {
  let lock = NSLock()
  var tap: FakeKeyTap?
  var pasted = 0
  var trusted = true

  var environment: DictationEnvironment {
    DictationEnvironment(
      accessibility: { [self] in lock.withLock { trusted } },
      promptAccessibility: { [self] in lock.withLock { trusted } },
      paste: { [self] in lock.withLock { pasted += 1; return trusted } },
      frontApp: { FrontApp(bundleId: "com.apple.Notes", name: "Notes") },
      makeKeyTap: { [self] onAction, _, _ in
        let tap = FakeKeyTap(onAction: onAction)
        lock.withLock { self.tap = tap }
        return tap
      })
  }
}

@Suite @MainActor struct DictationServerTests {
  let rig = FakeRig()
  let dictation = DictationRig()
  let out = Output()

  func server(status: @escaping @Sendable () -> Int = { 200 }) -> (HelperServer, FakeWorker) {
    let worker = FakeWorker { path, _ in
      path == "/v1/audio/transcriptions" ? (status(), status() == 200 ? #"{"text":" Hello there. "}"# : #"{"error":"down"}"#) : (404, "")
    }
    var env = environment(worker: worker, rig: rig)
    env.dictation = dictation.environment
    let out = self.out
    return (HelperServer(environment: env, write: { out.write($0) }), worker)
  }

  static let transcribe = #""transcription":{"baseUrl":"http://127.0.0.1:50061/v1","model":"cohere-transcribe-2-nano"}"#

  @Test func theKeyTapReportsOnlyActions() async {
    let (s, _) = server()
    await s.handle(#"{"id":1,"cmd":"dictation.key.set","params":{"key":{"kind":"rightCommand"}}}"#)
    #expect(out.response(1)?["result"]?["status"] == "live")
    #expect(dictation.tap?.key == .rightCommand)
    dictation.tap?.onAction(.down)
    #expect(out.events("dictation.key").last?["action"] == "down")
    await s.handle(#"{"id":2,"cmd":"dictation.key.set","params":{"key":{"kind":"custom","keyCode":0,"modifiers":[]}}}"#)
    #expect(out.response(2)?["error"]?["code"] == "bad_params")
    await s.handle(#"{"id":3,"cmd":"dictation.key.set","params":{"key":null}}"#)
    #expect(out.response(3)?["result"]?["status"] == "off")
  }

  @Test func recordsInMemoryTranscribesAndForgetsTheClip() async throws {
    let (s, worker) = server()
    await s.handle(#"{"id":1,"cmd":"dictation.key.set","params":{"key":{"kind":"rightCommand"}}}"#)
    await s.handle(#"{"id":2,"cmd":"dictation.start"}"#)
    #expect(out.response(2)?["result"]?["target"]?["app"] == "Notes")
    #expect(dictation.tap?.capturing == true)
    for _ in 0..<10 { rig.mic?.speak() }  // one second
    await s.handle(#"{"id":3,"cmd":"dictation.stop"}"#)
    #expect(dictation.tap?.capturing == false)
    #expect(rig.mic?.stopped == true)
    let clip = try #require(out.response(3)?["result"]?["clipId"]?.string)
    #expect(out.response(3)?["result"]?["durationMs"] == 1000)
    #expect((out.response(3)?["result"]?["peak"]).flatMap { if case .double(let d) = $0 { d } else { nil } }.map { $0 > 0.05 } == true)
    await s.handle(#"{"id":4,"cmd":"dictation.transcribe","params":{"clipId":"\#(clip)",\#(Self.transcribe)}}"#)
    #expect(out.response(4)?["result"]?["text"] == "Hello there.")
    #expect(worker.requests.first?.url?.absoluteString == "http://127.0.0.1:50061/v1/audio/transcriptions")
    // Gone once transcribed.
    await s.handle(#"{"id":5,"cmd":"dictation.transcribe","params":{"clipId":"\#(clip)",\#(Self.transcribe)}}"#)
    #expect(out.response(5)?["error"]?["code"] == "no_clip")
  }

  @Test func aFailedTranscriptionKeepsTheClipForAnotherTry() async throws {
    let status = Status(503)
    let (s, _) = server(status: { status.value })
    await s.handle(#"{"id":1,"cmd":"dictation.start"}"#)
    rig.mic?.speak()
    await s.handle(#"{"id":2,"cmd":"dictation.stop"}"#)
    let clip = try #require(out.response(2)?["result"]?["clipId"]?.string)
    await s.handle(#"{"id":3,"cmd":"dictation.transcribe","params":{"clipId":"\#(clip)",\#(Self.transcribe)}}"#)
    #expect(out.response(3)?["error"]?["code"] == "transcription_server")
    status.value = 200
    await s.handle(#"{"id":4,"cmd":"dictation.transcribe","params":{"clipId":"\#(clip)",\#(Self.transcribe)}}"#)
    #expect(out.response(4)?["result"]?["text"] == "Hello there.")
  }

  @Test func permissionAfterShutdownDoesNotStartDictation() async {
    let prompt = Gate()
    var env = environment(worker: .happy(), rig: rig)
    env.dictation = dictation.environment
    env.requestMic = { await prompt.wait(); return true }
    let out = self.out
    let s = HelperServer(environment: env, write: { out.write($0) })
    let start = Task { await s.handle(#"{"id":7,"cmd":"dictation.start"}"#) }
    #expect(await out.waitFor { prompt.arrived == 1 })
    await s.shutdown()
    prompt.release()
    await start.value
    #expect(out.response(7)?["error"]?["code"] == "shutting_down")
    #expect(rig.mic == nil)
  }

  @Test(arguments: [true, false])
  func anotherRecordingTakesPriorityWhileDictationWaits(meeting: Bool) async {
    let prompt = Gate()
    let tick = Gate()
    var env = environment(worker: .happy(), rig: rig)
    env.dictation = dictation.environment
    env.requestMic = { await prompt.wait(); return true }
    env.selfTestTick = { await tick.wait() }
    let out = self.out
    let s = HelperServer(environment: env, write: { out.write($0) })
    let start = Task { await s.handle(#"{"id":7,"cmd":"dictation.start"}"#) }
    #expect(await out.waitFor { prompt.arrived == 1 })
    let command = meeting ? OfflineStopTests.start : #"{"id":1,"cmd":"selftest.run","params":{"seconds":1}}"#
    let other = Task { await s.handle(command) }
    #expect(await out.waitFor { prompt.arrived == 2 })
    prompt.release()
    await start.value
    let expected: JSONValue = meeting ? "meeting" : "busy"
    #expect(out.response(7)?["error"]?["code"] == expected)
    tick.release()
    await other.value
    if meeting { await s.handle(#"{"id":2,"cmd":"record.stop"}"#) }
  }

  @Test func refusedDuringAMeetingAndCancelDropsTheAudio() async {
    let (s, _) = server()
    await s.handle(#"{"id":1,"cmd":"dictation.start"}"#)
    await s.handle(#"{"id":2,"cmd":"dictation.start"}"#)
    #expect(out.response(2)?["error"]?["code"] == "busy")
    await s.handle(#"{"id":3,"cmd":"dictation.cancel"}"#)
    #expect(out.response(3)?["result"]?["cancelled"] == true)
    await s.handle(#"{"id":4,"cmd":"dictation.stop"}"#)
    #expect(out.response(4)?["error"]?["code"] == "not_dictating")
  }

  @Test func pasteAndAccessibility() async {
    let (s, _) = server()
    await s.handle(#"{"id":1,"cmd":"dictation.paste"}"#)
    #expect(out.response(1)?["result"]?["pasted"] == true)
    dictation.lock.withLock { dictation.trusted = false }
    await s.handle(#"{"id":2,"cmd":"dictation.paste"}"#)
    #expect(out.response(2)?["result"]?["pasted"] == false)
    await s.handle(#"{"id":3,"cmd":"accessibility.status"}"#)
    #expect(out.response(3)?["result"]?["trusted"] == false)
  }
}

final class Status: @unchecked Sendable {
  private let lock = NSLock()
  private var _value: Int
  init(_ value: Int) { _value = value }
  var value: Int {
    get { lock.withLock { _value } }
    set { lock.withLock { _value = newValue } }
  }
}

@Suite @MainActor struct PasterTests {
  /// The layout's V: 9 on US/ANSI; some key, never nonsense, on any other.
  @Test func findsTheVKeyInTheCurrentLayout() {
    #expect((0..<128).contains(Int(Paster.vKeyCode())))
  }
}

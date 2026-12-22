import Foundation
import HelperCore

/// What the helper needs from the outside world, so the dispatcher runs in tests without
/// hardware, permissions or a network.
public struct HelperEnvironment: Sendable {
  public var version: String
  public var macos: String
  public var micStatus: @Sendable () -> CapturePermission.Status
  /// Asks for the mic if never asked; true when allowed.
  public var requestMic: @Sendable () async -> Bool
  /// Starts a short tap so macOS shows the system-audio prompt.
  public var primeSystemAudio: @Sendable () -> Void
  public var pipeline: RecordingPipeline.Dependencies
  public var transport: any HTTPTransport
  public var processSource: any InputProcessSource
  public var detectInterval: Duration = .seconds(1)
  public var callDebounce: TimeInterval = CallDetector.defaultDebounce
  /// How long a 401 waits for `token.update` before giving up.
  public var tokenTimeout: Duration = .seconds(60)
  public var defaultLanguage: String? = Locale.current.language.languageCode?.identifier
  public var now: @Sendable () -> Date = { Date() }
  /// Between the self-test's 100 ms measurements (tests feed audio here instead of waiting).
  public var selfTestTick: @Sendable () async -> Void = { try? await Task.sleep(for: .milliseconds(100)) }
  /// How long `record.start` waits for the person's own transcription server to answer a check
  /// before it starts anyway (a model still loading); a refusal or nothing listening fails at once.
  public var ownServerStartCheck: Duration = .seconds(8)
  /// The dictation key, Accessibility and the paste.
  public var dictation: DictationEnvironment = .live

  public init(
    version: String, macos: String, micStatus: @escaping @Sendable () -> CapturePermission.Status,
    requestMic: @escaping @Sendable () async -> Bool, primeSystemAudio: @escaping @Sendable () -> Void,
    pipeline: RecordingPipeline.Dependencies, transport: any HTTPTransport, processSource: any InputProcessSource
  ) {
    self.version = version
    self.macos = macos
    self.micStatus = micStatus
    self.requestMic = requestMic
    self.primeSystemAudio = primeSystemAudio
    self.pipeline = pipeline
    self.transport = transport
    self.processSource = processSource
  }

  public static var live: HelperEnvironment {
    let v = ProcessInfo.processInfo.operatingSystemVersion
    return HelperEnvironment(
      version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.0",
      macos: "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)",
      micStatus: { CapturePermission.microphone },
      requestMic: { await CapturePermission.ensureMicrophone() },
      primeSystemAudio: { DispatchQueue.main.async { CapturePermission.primeSystemAudio() } },
      pipeline: .live,
      transport: URLSessionTransport(followRedirects: false),
      processSource: CoreAudioProcessSource())
  }
}

/// Protocol v1 (docs/desktop-plan.md "Helper protocol (v1)"): one response per request, events
/// for everything else. Lines go to `write`, which must keep each line whole.
@MainActor
public final class HelperServer {
  private let env: HelperEnvironment
  private let write: @Sendable (String) -> Void
  private let log: @Sendable (String) -> Void

  private(set) var pipeline: RecordingPipeline?
  private var auth: HelperAuth?
  private var starting = false
  /// `record.stop` arrived while `record.start` was still asking for the mic or fetching keys.
  private var startCancelled = false
  /// The pipeline a pending `record.start` is starting.
  private var startingPipeline: RecordingPipeline?
  private var startWaiters: [CheckedContinuation<Void, Never>] = []
  private var stopping = false
  /// Waiting for a `record.stop` in progress to finish (shutdown).
  private var stopWaiters: [CheckedContinuation<Void, Never>] = []
  private var closing = false
  private var mode: RecordingMode = .realtime
  private var health: (mic: SourceHealth, system: SourceHealth) = (.ok, .ok)
  /// Speakers whose transcription is currently failing (reconnecting, or fallback uploads failing).
  private var transcriptionDown: Set<Speaker> = []
  /// Audio from an outage is being transcribed through the fallback.
  private var catchingUp = false
  private var detectTask: Task<Void, Never>?
  private var selfTest: Task<SelfTest.Report, Never>?
  // Dictation (voice typing): the key tap, the clip being recorded, finished clips in memory.
  private var keyTap: (any KeyTapping)?
  private var dictationCapture: DictationCapture?
  private var dictationStarting = false
  private var clips = DictationClips()

  public init(environment: HelperEnvironment, write: @escaping @Sendable (String) -> Void, log: @escaping @Sendable (String) -> Void = { _ in }) {
    self.env = environment
    self.write = write
    self.log = log
  }

  public var isRecording: Bool { pipeline != nil }
  public var isDetecting: Bool { detectTask != nil }

  /// One line from stdin. Returns once the request is answered.
  public func handle(_ line: String) async {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    switch HelperCodec.decode(trimmed) {
    case .failure(.notJSON):
      write(HelperCodec.failure(id: .null, HelperError("bad_request", "Each line must be a JSON object")))
    case .failure(.badRequest(let id, let message)):
      write(HelperCodec.failure(id: id, HelperError("bad_request", message)))
    case .success(let request):
      do {
        let result = try await dispatch(request)
        write(HelperCodec.success(id: request.id, result: result))
      } catch let error as HelperError {
        log("\(request.cmd) failed: \(error.code)")
        write(HelperCodec.failure(id: request.id, error))
      } catch {
        write(HelperCodec.failure(id: request.id, HelperError("internal", error.localizedDescription)))
      }
    }
  }

  /// stdin closed (or SIGTERM): stop detecting, and stop a recording properly (post the last
  /// segments and finish) without waiting for tokens nobody will send.
  /// Returns once nothing is recording: a recording is stopped properly (last segments posted,
  /// `/finish` called), a `record.stop` already in progress is waited for, and a start still
  /// asking for the mic or fetching keys is cancelled. Requests that are only waiting (a
  /// permission prompt) aren't waited for; see `RequestTracker`.
  public func shutdown() async {
    closing = true
    setDetection(false)
    keyTap?.configure(nil)
    _ = dictationCapture?.stop()
    dictationCapture = nil
    selfTest?.cancel()
    await auth?.close()
    if stopping {
      await withCheckedContinuation { stopWaiters.append($0) }
    } else if pipeline != nil || starting {
      _ = try? await stop()
    }
  }

  /// The default input or output device changed.
  public func deviceChanged(input: String?, output: String?) {
    var fields: [String: JSONValue] = [:]
    if let input { fields["input"] = .string(input) }
    if let output { fields["output"] = .string(output) }
    emit("device.changed", fields)
  }

  // MARK: Requests

  func dispatch(_ request: HelperRequest) async throws -> JSONValue {
    let p = request.params
    switch request.cmd {
    case "hello":
      if let version = p["protocol"]?.int, version != HelperCodec.protocolVersion {
        throw HelperError("unsupported_protocol", "This helper speaks protocol \(HelperCodec.protocolVersion)")
      }
      return ["protocol": .int(HelperCodec.protocolVersion), "version": .string(env.version), "macos": .string(env.macos)]
    case "permissions.status":
      return permissions()
    case "permissions.request":
      switch p["kind"]?.string {
      case "mic": _ = await env.requestMic()
      case "systemAudio": env.primeSystemAudio()
      default: throw HelperError.badParams("kind must be \"mic\" or \"systemAudio\"")
      }
      return permissions()
    case "record.start":
      return try await start(p)
    case "record.stop":
      return try await stop()
    case "token.update":
      guard let token = p["accessToken"]?.string, !token.isEmpty else { throw HelperError.badParams("accessToken is required") }
      await auth?.update(token)
      return [:]
    case "selftest.run":
      return try await runSelfTest(p)
    case "selftest.stop":
      return await stopSelfTest()
    case "transcribe.test":
      return try await testTranscriptionServer(p)
    case "accessibility.status":
      return ["trusted": .bool(env.dictation.accessibility())]
    case "accessibility.request":
      return ["trusted": .bool(env.dictation.promptAccessibility())]
    case "dictation.key.set":
      return try setDictationKey(p)
    case "dictation.start":
      return try await startDictation()
    case "dictation.stop":
      return try stopDictation()
    case "dictation.cancel":
      return cancelDictation()
    case "dictation.transcribe":
      return try await transcribeDictation(p)
    case "dictation.discard":
      guard let id = p["clipId"]?.string else { throw HelperError.badParams("clipId is required") }
      clips.remove(id)
      return [:]
    case "dictation.paste":
      return ["pasted": .bool(await env.dictation.paste())]
    case "detect.set":
      guard let enabled = p["enabled"]?.bool else { throw HelperError.badParams("enabled must be true or false") }
      setDetection(enabled)
      return [:]
    default:
      throw HelperError("unknown_command", "Unknown cmd \(request.cmd)")
    }
  }

  private func permissions() -> JSONValue {
    // System audio has no API to read; macOS asks when the first tap starts.
    ["mic": .string(env.micStatus().rawValue), "systemAudio": .string(CapturePermission.Status.unknown.rawValue)]
  }

  private func start(_ p: JSONValue) async throws -> JSONValue {
    guard !closing else { throw HelperError("shutting_down", "The helper is exiting") }
    guard pipeline == nil, !starting else { throw HelperError("busy", "Already recording") }
    guard selfTest == nil else { throw HelperError("busy", "A self-test is running") }
    guard let meetingID = p["meetingId"]?.string, !meetingID.isEmpty else { throw HelperError.badParams("meetingId is required") }
    guard let base = p["apiBase"]?.string, let apiBase = URL.typed(base) else {
      throw HelperError.badParams("apiBase must be an https URL (http only for localhost)")
    }
    guard let token = p["accessToken"]?.string, !token.isEmpty else { throw HelperError.badParams("accessToken is required") }
    let language = p["language"]?.string ?? env.defaultLanguage
    let options = RecordingOptions()
    // Their own server, when the app sends one: the only place this recording's audio goes.
    let ownServer = try Self.transcriptionServer(p["transcription"]).map { TranscriptionServerClient(server: $0, transport: env.transport) }

    starting = true
    startCancelled = false
    defer {
      starting = false
      startingPipeline = nil
      let waiters = startWaiters
      startWaiters = []
      for waiter in waiters { waiter.resume() }
    }
    guard await env.requestMic() else {
      throw HelperError("mic_denied", "Every App needs the microphone. Allow it in System Settings → Privacy & Security → Microphone.")
    }
    if startCancelled { throw Self.cancelledError }
    if let ownServer {
      try await checkOwnServer(ownServer, language: language)
      if startCancelled { throw Self.cancelledError }
    }
    let auth = HelperAuth(appURL: apiBase, token: token, timeout: env.tokenTimeout) { [weak self] in
      Task { @MainActor in self?.emit("token.needed") }
    }
    let pipeline = RecordingPipeline(
      meetingID: meetingID, api: APIClient(auth: auth, transport: env.transport), language: language,
      options: options, ownServer: ownServer, dependencies: env.pipeline
    ) { [weak self] event in self?.recordingEvent(event) }
    mode = ownServer == nil ? .realtime : .custom
    health = (.ok, .ok)
    transcriptionDown = []
    catchingUp = false
    self.auth = auth
    startingPipeline = pipeline
    do {
      try await pipeline.start()
    } catch {
      self.auth = nil
      if startCancelled || error is RecordingAborted { throw Self.cancelledError }
      throw Self.startError(error)
    }
    self.pipeline = pipeline
    log("recording started (\(mode.rawValue))")
    emitState()
    if closing { _ = try? await stop() }
    return ["startedAt": .string(env.now().formatted(.iso8601))]
  }

  static let cancelledError = HelperError("cancelled", "record.stop arrived before the recording started")

  // MARK: The person's own transcription server

  /// `{ baseUrl, model, apiKey? }` from `record.start`'s `transcription` or `transcribe.test`.
  /// Nil when there's none (null or absent): the recording then uses Scribe's transcription.
  static func transcriptionServer(_ value: JSONValue?) throws -> TranscriptionServer? {
    guard let value, value != .null else { return nil }
    guard case .object = value else { throw HelperError.badParams("transcription must be an object") }
    guard let text = value["baseUrl"]?.string, let baseURL = TranscriptionServer.typedBaseURL(text) else {
      throw HelperError.badParams("transcription.baseUrl must be an https URL (http only for this Mac or the local network)")
    }
    guard let model = value["model"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !model.isEmpty else {
      throw HelperError.badParams("transcription.model is required")
    }
    return TranscriptionServer(baseURL: baseURL, model: model, apiKey: value["apiKey"]?.string)
  }

  /// Before a recording starts: a server that refuses the request, or isn't there, fails the
  /// start with its reason (the recording never falls back to anything else). One that is only
  /// slow (a model still loading) doesn't: the channel keeps the audio and retries.
  private func checkOwnServer(_ client: TranscriptionServerClient, language: String?) async throws {
    do {
      _ = try await ChunkChannel.withTimeout(env.ownServerStartCheck) { try await client.check(language: language) }
    } catch let error as TranscriptionServerError {
      if case .status(let status, _) = error, !error.isPermanent {
        log("own transcription server answered \(status) at start; recording anyway")
        return
      }
      throw HelperError(
        "transcription_server", "\(error.localizedDescription) Start it, or turn off your own server in Settings → Transcription.")
    } catch is ChunkChannel.UploadTimedOut {
      log("own transcription server slow to answer at start; recording anyway")
    }
  }

  /// `transcribe.test { baseUrl, model, apiKey? }`: sends one second of silence to the server
  /// as a recording would, and answers how long it took and what came back.
  private func testTranscriptionServer(_ p: JSONValue) async throws -> JSONValue {
    guard let server = try Self.transcriptionServer(p) else { throw HelperError.badParams("baseUrl and model are required") }
    let client = TranscriptionServerClient(server: server, transport: env.transport)
    let began = ContinuousClock.now
    do {
      let text = try await client.check()
      let elapsed = ContinuousClock.now - began
      let ms = Int(elapsed.components.seconds * 1000 + elapsed.components.attoseconds / 1_000_000_000_000_000)
      log("transcription server test passed in \(ms) ms")
      return ["ms": .int(ms), "text": .string(text), "endpoint": .string(server.endpoint.absoluteString)]
    } catch let error as TranscriptionServerError {
      throw HelperError("transcription_server", error.localizedDescription)
    }
  }

  /// `selftest.run { seconds? }` (1–60, default 60): capture both sides locally until
  /// `selftest.stop` or `seconds` pass, streaming `levels` (10 Hz) and `selftest.progress` (the
  /// report so far, at the start and each second), and answer with the summary. Nothing leaves
  /// the Mac.
  private func runSelfTest(_ p: JSONValue) async throws -> JSONValue {
    guard !closing else { throw HelperError("shutting_down", "The helper is exiting") }
    guard pipeline == nil, !starting else { throw HelperError("busy", "Recording; stop first") }
    guard selfTest == nil else { throw HelperError("busy", "A self-test is already running") }
    var seconds = 60
    if let value = p["seconds"], value != .null {
      guard let n = value.int, (1...60).contains(n) else { throw HelperError.badParams("seconds must be 1–60") }
      seconds = n
    }
    let test = SelfTest(dependencies: env.pipeline, requestMic: env.requestMic, tick: env.selfTestTick)
    let task = Task { @MainActor [weak self] in
      await test.run(
        seconds: seconds,
        onLevels: { mic, system in
          self?.emit("levels", ["mic": .double(Self.round(mic)), "system": .double(Self.round(system))])
        },
        onProgress: { report in
          guard case .object(let fields) = report.json else { return }
          self?.emit("selftest.progress", fields)
        })
    }
    selfTest = task
    defer { selfTest = nil }
    let report = await task.value
    log("self-test: mic \(report.mic.status.rawValue), system \(report.system.status.rawValue)")
    return report.json
  }

  /// `selftest.stop`: ends a running self-test, whose `selftest.run` then answers with what it
  /// heard so far. `{ stopped: false }` when none was running.
  private func stopSelfTest() async -> JSONValue {
    guard let selfTest else { return ["stopped": false] }
    selfTest.cancel()
    _ = await selfTest.value
    return ["stopped": true]
  }

  private func stop() async throws -> JSONValue {
    if starting, pipeline == nil, !stopping {
      if startingPipeline?.isRunning == true {
        // Capture already began: let start finish, then stop it like any recording.
        await withCheckedContinuation { startWaiters.append($0) }
      } else {
        // Still asking for the mic or fetching keys: start won't capture. A pending 401 wait
        // fails at once.
        startCancelled = true
        startingPipeline?.abort()
        await auth?.close()
        log("start cancelled by stop")
        return ["segments": 0, "cancelled": true]
      }
    }
    guard let pipeline, !stopping else { throw HelperError("not_recording", "Not recording") }
    stopping = true
    defer {
      stopping = false
      let waiters = stopWaiters
      stopWaiters = []
      for waiter in waiters { waiter.resume() }
    }
    let result = await pipeline.stop()
    self.pipeline = nil
    await auth?.close()
    auth = nil
    let echo = pipeline.echoCounts
    log("recording stopped (\(result.segments) segments; echo: \(echo.dropped) dropped, \(echo.trimmed) trimmed)")
    if let problem = result.problem { emitError("save_failed", problem) }
    emitState()
    var answer: [String: JSONValue] = ["segments": .int(result.segments), "finished": .bool(result.finished)]
    if !result.unsaved.isEmpty {
      log("\(result.unsaved.count) segment(s) unsaved; handed back to the app")
      answer["unsaved"] = .array(result.unsaved.map(Self.segmentJSON))
    }
    return .object(answer)
  }

  static func startError(_ error: Error) -> HelperError {
    switch error {
    case APIError.signedOut: HelperError("signed_out", error.localizedDescription)
    case APIError.accessLogin: HelperError("access_login", error.localizedDescription)
    case APIError.server(let status, let code, _): HelperError(code ?? "http_\(status)", error.localizedDescription)
    case is CaptureError: HelperError("capture_failed", error.localizedDescription)
    case is TranscriptionServerError: HelperError("transcription_server", error.localizedDescription)
    default: HelperError("start_failed", error.localizedDescription)
    }
  }

  // MARK: Events

  private func recordingEvent(_ event: RecordingEvent) {
    switch event {
    case .mode(let mode):
      self.mode = mode
      if pipeline != nil { emitState() }
    case .delta(let speaker, let text, let itemID):
      emit("transcript.delta", ["speaker": .string(speaker.rawValue), "text": .string(text), "itemId": .string(itemID)])
    case .segment(let s):
      emit("transcript.segment", Self.segmentFields(s))
    case .transcriptionProblem(let speaker, let problem):
      if let problem { emitError("transcription", "\(speaker == .me ? "Your mic" : "Their side"): \(problem)") }
      let before = transcriptionStatus
      if problem != nil { transcriptionDown.insert(speaker) } else { transcriptionDown.remove(speaker) }
      if transcriptionStatus != before, pipeline != nil { emitState() }
    case .captureProblem(_, let problem):
      if let problem { emitError("capture", problem) }
    case .health(let mic, let system):
      health = (mic, system)
      if pipeline != nil { emitState() }
    case .levels(let mic, let system):
      emit("levels", ["mic": .double(Self.round(mic)), "system": .double(Self.round(system))])
    case .saveProblem(let message):
      emitError("save_failed", message)
    case .catchingUp(let active):
      let before = transcriptionStatus
      catchingUp = active
      if transcriptionStatus != before, pipeline != nil { emitState() }
    case .catchUpProblem(let speaker, let message):
      emitError("transcription", "\(speaker == .me ? "Your mic" : "Their side") (catching up): \(message)")
    case .fallbackBacklog(let speaker, let message):
      emitError("fallback_backlog", "\(speaker == .me ? "Your mic" : "Their side"): \(message)")
    }
  }

  static func segmentFields(_ s: Segment) -> [String: JSONValue] {
    [
      "seq": .int(s.seq), "speaker": .string(s.speaker.rawValue), "text": .string(s.text),
      "startedMs": .int(s.startedMs), "endedMs": .int(s.endedMs),
    ]
  }

  static func segmentJSON(_ s: Segment) -> JSONValue { .object(segmentFields(s)) }

  private static func round(_ v: Double) -> Double { (v * 1000).rounded() / 1000 }

  /// `reconnecting` while any speaker's transcription is down, then `catching_up` while the audio
  /// kept during the outage uploads, else `live`.
  private var transcriptionStatus: String {
    if !transcriptionDown.isEmpty { return "reconnecting" }
    return catchingUp ? "catching_up" : "live"
  }

  private func emitState() {
    var fields: [String: JSONValue] = [
      "recording": .bool(pipeline != nil), "mode": .string(mode.rawValue),
      "mic": .string(health.mic.rawValue), "system": .string(health.system.rawValue),
      "transcription": .string(transcriptionStatus),
    ]
    if let id = pipeline?.meetingID { fields["meetingId"] = .string(id) }
    emit("state", fields)
  }

  private func emitError(_ code: String, _ message: String, fatal: Bool = false) {
    log("error \(code)")
    emit("error", ["code": .string(code), "message": .string(message), "fatal": .bool(fatal)])
  }

  private func emit(_ name: String, _ fields: [String: JSONValue] = [:]) {
    write(HelperCodec.event(name, fields))
  }

  // MARK: Dictation

  /// `dictation.key.set { key: null | { kind, keyCode?, modifiers? } }`: the key to watch, or none
  /// (the tap is removed). Answers the tap's status now; `dictation.tap` events follow changes.
  private func setDictationKey(_ p: JSONValue) throws -> JSONValue {
    var key: DictationKey?
    if let value = p["key"], value != .null {
      let modifiers: [String] = {
        if case .array(let a) = value["modifiers"] ?? .null { return a.compactMap(\.string) }
        return []
      }()
      guard let kind = value["kind"]?.string, let parsed = DictationKey(kind: kind, keyCode: value["keyCode"]?.int, modifiers: modifiers) else {
        throw HelperError.badParams("key must be rightCommand, rightOption, fn, or custom with a keyCode and ⌘, ⌃ or ⌥")
      }
      key = parsed
    }
    if key == nil, keyTap == nil { return ["status": .string(KeyTapStatus.off.rawValue)] }
    if keyTap == nil {
      let write = self.write
      keyTap = env.dictation.makeKeyTap(
        { action in write(HelperCodec.event("dictation.key", ["action": .string(action.rawValue)])) },
        { status in write(HelperCodec.event("dictation.tap", ["status": .string(status.rawValue)])) },
        log)
    }
    keyTap?.configure(key)
    return ["status": .string(keyTap?.status.rawValue ?? KeyTapStatus.off.rawValue)]
  }

  private func checkDictationAvailability() throws {
    guard !closing else { throw HelperError("shutting_down", "The helper is exiting") }
    guard pipeline == nil, !starting else { throw HelperError("meeting", "Scribe is recording a meeting") }
    guard selfTest == nil else { throw HelperError("busy", "An audio check is running") }
  }

  /// `dictation.start`: the mic into memory, with `dictation.level` events. Refused during a
  /// meeting recording or an audio check.
  private func startDictation() async throws -> JSONValue {
    try checkDictationAvailability()
    guard dictationCapture == nil, !dictationStarting else { throw HelperError("busy", "Already dictating") }
    dictationStarting = true
    defer { dictationStarting = false }
    let target = env.dictation.frontApp()
    guard await env.requestMic() else {
      throw HelperError("mic_denied", "Every App needs the microphone. Allow it in System Settings → Privacy & Security → Microphone.")
    }
    // Other requests can run on the main actor while the permission prompt is open.
    try checkDictationAvailability()
    let capture = DictationCapture()
    let write = self.write
    do {
      try capture.start(makeMic: env.pipeline.makeMic) { level in
        write(HelperCodec.event("dictation.level", ["level": .double((level * 1000).rounded() / 1000)]))
      }
    } catch {
      throw HelperError("capture_failed", error.localizedDescription)
    }
    dictationCapture = capture
    keyTap?.setCapturing(true)
    var answer: [String: JSONValue] = ["startedAt": .string(env.now().formatted(.iso8601))]
    if let target { answer["target"] = ["bundleId": .string(target.bundleId), "app": .string(target.name)] }
    return .object(answer)
  }

  /// `dictation.stop`: ends the capture and keeps the clip in memory; answers its id, length and
  /// loudest sample (0–1).
  private func stopDictation() throws -> JSONValue {
    guard let capture = dictationCapture else { throw HelperError("not_dictating", "Not dictating") }
    dictationCapture = nil
    keyTap?.setCapturing(false)
    let (pcm, loudest) = capture.stop()
    let id = Random.token(bytes: 9)
    clips.add(id, pcm)
    return ["clipId": .string(id), "durationMs": .int(DictationCapture.durationMs(pcm)), "peak": .double((loudest * 1000).rounded() / 1000)]
  }

  private func cancelDictation() -> JSONValue {
    keyTap?.setCapturing(false)
    guard let capture = dictationCapture else { return ["cancelled": false] }
    dictationCapture = nil
    _ = capture.stop()
    return ["cancelled": true]
  }

  /// `dictation.transcribe { clipId, transcription: { baseUrl, model, apiKey? }, language? }`:
  /// the clip to that server (On this Mac's local server, or the person's own). The clip is
  /// dropped once it transcribes; after a failure it's kept for another try.
  private func transcribeDictation(_ p: JSONValue) async throws -> JSONValue {
    guard let id = p["clipId"]?.string else { throw HelperError.badParams("clipId is required") }
    guard let server = try Self.transcriptionServer(p["transcription"]) else { throw HelperError.badParams("transcription is required") }
    guard let pcm = clips.get(id) else { throw HelperError("no_clip", "That recording is gone. Dictate it again.") }
    let language = p["language"]?.string ?? env.defaultLanguage
    let client = TranscriptionServerClient(server: server, transport: env.transport)
    let began = ContinuousClock.now
    do {
      // Off the main actor: resampling a long clip would hold up every other request and the key tap.
      let wav = await Task.detached(priority: .userInitiated) { TranscriptionServerClient.wav(pcm24k: pcm) }.value
      let text = try await client.transcribe(wav: wav, language: language)
      let elapsed = ContinuousClock.now - began
      let ms = Int(elapsed.components.seconds * 1000 + elapsed.components.attoseconds / 1_000_000_000_000_000)
      clips.remove(id)
      log("dictation transcribed in \(ms) ms")
      return ["text": .string(text), "ms": .int(ms)]
    } catch let error as TranscriptionServerError {
      throw HelperError("transcription_server", error.localizedDescription)
    }
  }

  // MARK: Call detection

  private func setDetection(_ enabled: Bool) {
    if !enabled {
      detectTask?.cancel()
      detectTask = nil
      return
    }
    guard detectTask == nil else { return }
    var watcher = CallWatcher(source: env.processSource, debounce: env.callDebounce)
    let interval = env.detectInterval
    let now = env.now
    detectTask = Task { [weak self] in
      while !Task.isCancelled {
        let events = watcher.poll(now: now())
        for event in events { self?.callEvent(event) }
        try? await Task.sleep(for: interval)
      }
    }
  }

  private func callEvent(_ event: CallEvent) {
    switch event {
    case .started(let app):
      log("call started: \(app.bundleID)")
      emit("call.started", ["bundleId": .string(app.bundleID), "appName": .string(app.name)])
    case .ended(let app):
      log("call ended: \(app.bundleID)")
      emit("call.ended", ["bundleId": .string(app.bundleID), "appName": .string(app.name)])
    }
  }
}

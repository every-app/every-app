import ApplicationServices
import Carbon
import CoreGraphics
import Foundation
import HelperCore

// The dictation key and the paste, ported from Scrawl (src/capture/macos.rs: the key tap, its
// callback, `wait_for_modifiers_released` and `post_synthetic_cmd_v`; src/dictation.rs: `paste`).
// MIT License, Copyright (c) 2026 Kit Langton.
//
// An active event tap (kCGEventTapOptionDefault) needs Accessibility only; a listen-only one would
// need Input Monitoring. macOS charges the grant to the responsible process: Every App, which
// spawned this helper. The tap hands every event on unchanged except a custom chord's own key.
// Secure input (password fields) hides keys from it, which is fine.

/// Accessibility for this process (its responsible app).
public enum Accessibility {
  public static var trusted: Bool { AXIsProcessTrusted() }

  /// Shows macOS's "would like to control this computer" prompt if it was never answered; true
  /// when already trusted.
  @discardableResult
  public static func prompt() -> Bool {
    let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
    return AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
  }
}

/// What the tap can do right now.
public enum KeyTapStatus: String, Sendable {
  /// No dictation key set.
  case off
  /// Delivering key events.
  case live
  /// Accessibility isn't on for Every App: no tap can be made.
  case noAccess
  /// Accessibility is on but macOS refused the tap (rare; tried again every 2 s).
  case failed
}

public protocol KeyTapping: AnyObject, Sendable {
  /// Sets the key (nil: no tap) and starts keeping the tap in step with Accessibility.
  func configure(_ key: DictationKey?)
  /// A dictation is recording: Esc counts while it does.
  func setCapturing(_ capturing: Bool)
  var status: KeyTapStatus { get }
}

/// The real tap, on its own thread with its own run loop. A 500 ms timer keeps it in step with
/// Accessibility: made once it's on (no relaunch), removed when it's turned off (an active tap
/// whose grant is gone can hold up input), re-enabled when macOS disabled it for a slow callback.
public final class KeyTap: KeyTapping, @unchecked Sendable {
  private let lock = NSLock()
  private var matcher = KeyMatcher()
  private var tap: CFMachPort?
  private var source: CFRunLoopSource?
  private var runLoop: CFRunLoop?
  private var thread: Thread?
  private var timer: DispatchSourceTimer?
  private var lastTry = Date.distantPast
  private var _status: KeyTapStatus = .off
  private let onAction: @Sendable (KeyAction) -> Void
  private let onStatus: @Sendable (KeyTapStatus) -> Void
  private let log: @Sendable (String) -> Void

  public init(onAction: @escaping @Sendable (KeyAction) -> Void, onStatus: @escaping @Sendable (KeyTapStatus) -> Void, log: @escaping @Sendable (String) -> Void = { _ in }) {
    self.onAction = onAction
    self.onStatus = onStatus
    self.log = log
  }

  public var status: KeyTapStatus { lock.withLock { _status } }

  public func configure(_ key: DictationKey?) {
    lock.withLock { matcher.setKey(key) }
    if key == nil {
      timer?.cancel()
      timer = nil
      removeTap()
      setStatus(.off)
      return
    }
    if timer == nil {
      let t = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
      t.schedule(deadline: .now(), repeating: .milliseconds(500))
      t.setEventHandler { [weak self] in self?.check() }
      t.resume()
      timer = t
    }
    // Answer with the real status, not "off" until the timer's first run.
    check()
  }

  public func setCapturing(_ capturing: Bool) {
    lock.withLock { matcher.capturing = capturing }
  }

  private func setStatus(_ status: KeyTapStatus) {
    let changed: Bool = lock.withLock {
      guard _status != status else { return false }
      _status = status
      return true
    }
    if changed {
      log("key tap: \(status.rawValue)")
      onStatus(status)
    }
  }

  private func check() {
    let hasKey = lock.withLock { matcher.key != nil }
    guard hasKey else { return }
    let trusted = Accessibility.trusted
    let existing = lock.withLock { tap }
    if !trusted {
      if existing != nil { removeTap() }
      setStatus(.noAccess)
      return
    }
    if let existing {
      if !CGEvent.tapIsEnabled(tap: existing) { CGEvent.tapEnable(tap: existing, enable: true) }
      setStatus(CGEvent.tapIsEnabled(tap: existing) ? .live : .failed)
      return
    }
    let due: Bool = lock.withLock {
      guard thread == nil, Date().timeIntervalSince(lastTry) >= 2 else { return false }
      lastTry = Date()
      return true
    }
    if due { startTap() }
  }

  private func startTap() {
    let t = Thread { [weak self] in self?.runTap() }
    t.name = "everyapp-key-tap"
    t.qualityOfService = .userInteractive
    lock.withLock { thread = t }
    t.start()
  }

  private func runTap() {
    let mask: CGEventMask = (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.keyUp.rawValue) | (1 << CGEventType.flagsChanged.rawValue)
    let info = Unmanaged.passUnretained(self).toOpaque()
    guard
      let port = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .defaultTap, eventsOfInterest: mask,
        callback: keyTapCallback, userInfo: info)
    else {
      log("key tap: CGEventTapCreate failed (Accessibility \(Accessibility.trusted ? "on" : "off"))")
      lock.withLock { thread = nil }
      setStatus(Accessibility.trusted ? .failed : .noAccess)
      return
    }
    let src = CFMachPortCreateRunLoopSource(nil, port, 0)
    let loop = CFRunLoopGetCurrent()
    lock.withLock {
      tap = port
      source = src
      runLoop = loop
    }
    CFRunLoopAddSource(loop, src, .commonModes)
    CGEvent.tapEnable(tap: port, enable: true)
    setStatus(.live)
    CFRunLoopRun()
    CGEvent.tapEnable(tap: port, enable: false)
    CFRunLoopRemoveSource(loop, src, .commonModes)
    CFMachPortInvalidate(port)
    lock.withLock {
      if tap === port {
        tap = nil
        source = nil
        runLoop = nil
      }
      thread = nil
    }
  }

  private func removeTap() {
    let (port, loop): (CFMachPort?, CFRunLoop?) = lock.withLock { (tap, runLoop) }
    if let port { CGEvent.tapEnable(tap: port, enable: false) }
    if let loop { CFRunLoopStop(loop) }
  }

  /// On the tap's thread. Keep it quick: macOS disables a tap whose callback is slow.
  fileprivate func handle(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let port = lock.withLock({ tap }) { CGEvent.tapEnable(tap: port, enable: true) }
      return Unmanaged.passUnretained(event)
    }
    guard let kind = KeyEventType(rawValue: type.rawValue) else { return Unmanaged.passUnretained(event) }
    let keyCode = Int(event.getIntegerValueField(.keyboardEventKeycode))
    let autorepeat = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
    let result = lock.withLock { matcher.handle(type: kind, keyCode: keyCode, flags: event.flags.rawValue, autorepeat: autorepeat) }
    if let action = result.action { onAction(action) }
    return result.swallow ? nil : Unmanaged.passUnretained(event)
  }
}

private func keyTapCallback(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, info: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
  guard let info else { return Unmanaged.passUnretained(event) }
  return Unmanaged<KeyTap>.fromOpaque(info).takeUnretainedValue().handle(type: type, event: event)
}

/// ⌘V into the app in front, as Scrawl does it: wait (up to 350 ms) for the person's modifiers to
/// come up, so a held ⌥ doesn't make it ⌥⌘V, then post V down and up with ⌘.
public enum Paster {
  /// The key that types "v" in the current keyboard layout (Scrawl's `layout_v_keycode`): on
  /// Dvorak it isn't ANSI V's 9, and ⌘ shortcuts follow the layout. 9 when it can't be read.
  @MainActor
  static func vKeyCode() -> CGKeyCode {
    let fallback = CGKeyCode(KeyCodes.v)
    guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
      let pointer = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
    else { return fallback }
    let data = Unmanaged<CFData>.fromOpaque(pointer).takeUnretainedValue() as Data
    return data.withUnsafeBytes { raw -> CGKeyCode in
      guard let layout = raw.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return fallback }
      for code in 0..<128 {
        var dead: UInt32 = 0
        var length = 0
        var chars = [UniChar](repeating: 0, count: 4)
        let status = UCKeyTranslate(
          layout, UInt16(code), UInt16(kUCKeyActionDown), 0, UInt32(LMGetKbdType()),
          OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, chars.count, &length, &chars)
        if status == noErr, length == 1, chars[0] == UniChar(118) { return CGKeyCode(code) }  // "v"
      }
      return fallback
    }
  }

  /// False without Accessibility (the text stays on the clipboard).
  @MainActor
  public static func pasteFromClipboard() async -> Bool {
    guard Accessibility.trusted else { return false }
    let deadline = Date().addingTimeInterval(0.35)
    while Date() < deadline {
      let flags = CGEventSource.flagsState(.combinedSessionState).rawValue | CGEventSource.flagsState(.hidSystemState).rawValue
      if flags & KeyFlags.modifiers == 0 { break }
      try? await Task.sleep(for: .milliseconds(10))
    }
    try? await Task.sleep(for: .milliseconds(20))
    let v = vKeyCode()
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: v, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: v, keyDown: false)
    else { return false }
    down.flags = .maskCommand
    up.flags = .maskCommand
    down.post(tap: .cghidEventTap)
    try? await Task.sleep(for: .milliseconds(12))
    up.post(tap: .cghidEventTap)
    return true
  }
}

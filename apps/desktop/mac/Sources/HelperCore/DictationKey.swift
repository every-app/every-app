import Foundation

// The dictation key, read from an active key event tap (HelperRecording/KeyTap.swift). The key
// handling is ported from Scrawl (src/capture/macos.rs, the key tap callback), MIT License,
// Copyright (c) 2026 Kit Langton. This file is the pure part: which raw key events are the
// dictation key going down or up, which are another key (a chord, so not a dictation), and which
// are Esc. The tap-or-hold decision is main's (src/main/dictation/keyMachine.ts).

/// The key that starts and stops a dictation.
public enum DictationKey: Sendable, Equatable {
  case rightCommand
  case rightOption
  case fn
  /// A modifier chord plus one key, e.g. ⌥Space. `modifiers` is CGEventFlags bits (⌘⌃⌥⇧ only).
  case custom(keyCode: Int, modifiers: UInt64)

  /// `{ kind: "rightCommand" | "rightOption" | "fn" }` or `{ kind: "custom", keyCode, modifiers: ["cmd", …] }`.
  public init?(kind: String, keyCode: Int?, modifiers: [String]) {
    switch kind {
    case "rightCommand": self = .rightCommand
    case "rightOption": self = .rightOption
    case "fn": self = .fn
    case "custom":
      guard let keyCode, (0...255).contains(keyCode) else { return nil }
      var flags: UInt64 = 0
      for m in modifiers {
        switch m {
        case "cmd": flags |= KeyFlags.command
        case "ctrl": flags |= KeyFlags.control
        case "alt": flags |= KeyFlags.alternate
        case "shift": flags |= KeyFlags.shift
        default: return nil
        }
      }
      // A plain key would type into every app; a chord needs at least one of ⌘⌃⌥.
      guard flags & (KeyFlags.command | KeyFlags.control | KeyFlags.alternate) != 0 else { return nil }
      self = .custom(keyCode: keyCode, modifiers: flags)
    default: return nil
    }
  }
}

/// CGEventFlags bits and the device-dependent bits (IOKit's NX_DEVICE*KEYMASK) that say which
/// side's modifier is down.
public enum KeyFlags {
  public static let shift: UInt64 = 1 << 17
  public static let control: UInt64 = 1 << 18
  public static let alternate: UInt64 = 1 << 19
  public static let command: UInt64 = 1 << 20
  public static let secondaryFn: UInt64 = 1 << 23
  public static let modifiers: UInt64 = shift | control | alternate | command
  public static let deviceRightCommand: UInt64 = 0x10
  public static let deviceRightAlternate: UInt64 = 0x40
}

public enum KeyCodes {
  public static let escape = 53
  public static let rightCommand = 54
  public static let rightOption = 61
  public static let function = 63
  /// The globe key on newer Apple keyboards.
  public static let globe = 179
  public static let v = 9
}

/// CGEventType raw values the tap listens to.
public enum KeyEventType: UInt32, Sendable {
  case keyDown = 10
  case keyUp = 11
  case flagsChanged = 12
}

public enum KeyAction: String, Sendable, Equatable {
  /// The dictation key went down on its own.
  case down
  /// It came up.
  case up
  /// Another key (or modifier) while it was held: a chord, so not a dictation.
  case other
  /// Esc while it was held or while a dictation records.
  case escape
}

/// Decides, per raw key event, what it means for dictation. Never says which other key was
/// pressed: `other` and `escape` are all that leave the tap, and only while the dictation key is
/// held or a dictation records, so ordinary typing is never reported.
public struct KeyMatcher: Sendable {
  public var key: DictationKey?
  /// A dictation is recording (the helper's own `dictation.start`): Esc then counts.
  public var capturing = false
  public private(set) var held = false

  public init(key: DictationKey? = nil) { self.key = key }

  public mutating func setKey(_ key: DictationKey?) {
    self.key = key
    held = false
  }

  /// What the event means, and whether to swallow it (only a custom chord's own key, which would
  /// otherwise type into the app in front). Modifier keys always pass through.
  public mutating func handle(type: KeyEventType, keyCode: Int, flags: UInt64, autorepeat: Bool) -> (action: KeyAction?, swallow: Bool) {
    guard let key else { return (nil, false) }
    switch type {
    case .flagsChanged:
      switch key {
      case .rightCommand:
        return modifier(keyCode == KeyCodes.rightCommand, isDown: flags & KeyFlags.deviceRightCommand != 0,
                        others: flags & (KeyFlags.control | KeyFlags.alternate | KeyFlags.shift), keyCode: keyCode)
      case .rightOption:
        return modifier(keyCode == KeyCodes.rightOption, isDown: flags & KeyFlags.deviceRightAlternate != 0,
                        others: flags & (KeyFlags.control | KeyFlags.command | KeyFlags.shift), keyCode: keyCode)
      case .fn:
        return modifier(keyCode == KeyCodes.function || keyCode == KeyCodes.globe, isDown: flags & KeyFlags.secondaryFn != 0,
                        others: flags & KeyFlags.modifiers, keyCode: keyCode)
      case .custom:
        return (nil, false)
      }
    case .keyDown:
      if case .custom(let code, let mods) = key, keyCode == code, flags & KeyFlags.modifiers == mods {
        if autorepeat { return (nil, true) }
        if held { return (nil, true) }
        held = true
        return (.down, true)
      }
      if keyCode == KeyCodes.escape, held || capturing { return (.escape, false) }
      if held { return (.other, false) }
      return (nil, false)
    case .keyUp:
      if case .custom(let code, _) = key, keyCode == code, held {
        held = false
        return (.up, true)
      }
      return (nil, false)
    }
  }

  /// A modifier dictation key: `mine` says the event is about that key, `isDown` whether its
  /// device bit is set, `others` the other modifiers down with it.
  private mutating func modifier(_ mine: Bool, isDown: Bool, others: UInt64, keyCode: Int) -> (action: KeyAction?, swallow: Bool) {
    if mine {
      if isDown, !held {
        // Down together with ⌃⌥⇧ (or ⌘ for the others) is a chord, never a dictation.
        guard others == 0 else { return (nil, false) }
        held = true
        return (.down, false)
      }
      if !isDown, held {
        held = false
        return (.up, false)
      }
      return (nil, false)
    }
    // Another modifier went down or up while it's held: a chord.
    if held { return (.other, false) }
    return (nil, false)
  }
}

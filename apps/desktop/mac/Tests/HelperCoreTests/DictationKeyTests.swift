import Testing
import HelperCore

/// The dictation key from raw tap events: Right ⌘ alone, chords, Esc, Fn and a custom chord.
@Suite struct DictationKeyTests {
  let rcmd = KeyFlags.command | KeyFlags.deviceRightCommand

  @Test func rightCommandAloneGoesDownAndUp() {
    var m = KeyMatcher(key: .rightCommand)
    #expect(m.handle(type: .flagsChanged, keyCode: 54, flags: rcmd, autorepeat: false).action == .down)
    #expect(m.held)
    #expect(m.handle(type: .flagsChanged, keyCode: 54, flags: 0, autorepeat: false).action == .up)
    #expect(!m.held)
  }

  @Test func leftCommandIsNotIt() {
    var m = KeyMatcher(key: .rightCommand)
    // Left ⌘ (55) sets ⌘ without the right-side device bit.
    #expect(m.handle(type: .flagsChanged, keyCode: 55, flags: KeyFlags.command | 0x8, autorepeat: false).action == nil)
    #expect(!m.held)
  }

  @Test func withShiftItIsAChordNotADictation() {
    var m = KeyMatcher(key: .rightCommand)
    #expect(m.handle(type: .flagsChanged, keyCode: 54, flags: rcmd | KeyFlags.shift, autorepeat: false).action == nil)
    #expect(!m.held)
  }

  @Test func anotherKeyWhileHeldIsOtherAndPassesThrough() {
    var m = KeyMatcher(key: .rightCommand)
    _ = m.handle(type: .flagsChanged, keyCode: 54, flags: rcmd, autorepeat: false)
    // ⌘C with the right hand still copies: reported as other, never swallowed.
    let c = m.handle(type: .keyDown, keyCode: 8, flags: rcmd, autorepeat: false)
    #expect(c.action == .other)
    #expect(!c.swallow)
    // A modifier joining is a chord too.
    #expect(m.handle(type: .flagsChanged, keyCode: 56, flags: rcmd | KeyFlags.shift, autorepeat: false).action == .other)
  }

  @Test func typingIsNeverReportedWhenNothingIsHeld() {
    var m = KeyMatcher(key: .rightCommand)
    #expect(m.handle(type: .keyDown, keyCode: 0, flags: 0, autorepeat: false).action == nil)
    #expect(m.handle(type: .keyDown, keyCode: 53, flags: 0, autorepeat: false).action == nil)
    m.capturing = true
    #expect(m.handle(type: .keyDown, keyCode: 0, flags: 0, autorepeat: false).action == nil)
    #expect(m.handle(type: .keyDown, keyCode: 53, flags: 0, autorepeat: false).action == .escape)
  }

  @Test func rightOptionAndFn() {
    var o = KeyMatcher(key: .rightOption)
    #expect(o.handle(type: .flagsChanged, keyCode: 61, flags: KeyFlags.alternate | KeyFlags.deviceRightAlternate, autorepeat: false).action == .down)
    #expect(o.handle(type: .flagsChanged, keyCode: 61, flags: 0, autorepeat: false).action == .up)
    var f = KeyMatcher(key: .fn)
    #expect(f.handle(type: .flagsChanged, keyCode: 63, flags: KeyFlags.secondaryFn, autorepeat: false).action == .down)
    // Fn + arrow: another key, so a chord.
    #expect(f.handle(type: .keyDown, keyCode: 123, flags: KeyFlags.secondaryFn, autorepeat: false).action == .other)
    #expect(f.handle(type: .flagsChanged, keyCode: 63, flags: 0, autorepeat: false).action == .up)
  }

  @Test func aCustomChordIsSwallowedAndRepeatsDontCount() {
    var m = KeyMatcher(key: DictationKey(kind: "custom", keyCode: 49, modifiers: ["alt"]))
    let down = m.handle(type: .keyDown, keyCode: 49, flags: KeyFlags.alternate, autorepeat: false)
    #expect(down.action == .down)
    #expect(down.swallow)
    #expect(m.handle(type: .keyDown, keyCode: 49, flags: KeyFlags.alternate, autorepeat: true) == (nil, true))
    let up = m.handle(type: .keyUp, keyCode: 49, flags: KeyFlags.alternate, autorepeat: false)
    #expect(up.action == .up)
    #expect(up.swallow)
    // Space without ⌥ is just typing.
    #expect(m.handle(type: .keyDown, keyCode: 49, flags: 0, autorepeat: false) == (nil, false))
  }

  @Test func customKeysThatWouldTypeAreRefused() {
    #expect(DictationKey(kind: "custom", keyCode: 0, modifiers: []) == nil)
    #expect(DictationKey(kind: "custom", keyCode: 0, modifiers: ["shift"]) == nil)
    #expect(DictationKey(kind: "custom", keyCode: 0, modifiers: ["cmd", "nope"]) == nil)
    #expect(DictationKey(kind: "custom", keyCode: 0, modifiers: ["cmd"]) == .custom(keyCode: 0, modifiers: KeyFlags.command))
  }

  @Test func changingTheKeyForgetsAHeldOne() {
    var m = KeyMatcher(key: .rightCommand)
    _ = m.handle(type: .flagsChanged, keyCode: 54, flags: rcmd, autorepeat: false)
    m.setKey(.fn)
    #expect(!m.held)
  }
}

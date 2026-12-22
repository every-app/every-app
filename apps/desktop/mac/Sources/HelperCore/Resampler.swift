import Foundation
#if canImport(Accelerate)
import Accelerate
#endif

/// Streaming sample-rate converter for mono Float audio: a windowed-sinc (Blackman) low-pass
/// interpolator, so downsampling 48 kHz to 24 kHz doesn't fold the top octave back into speech.
/// Chunks can be any size; feeding a signal in pieces gives the same output as feeding it whole.
///
/// The filter is worked out once, as a table with a row per phase: how far an output sample sits
/// past the input sample before it. Two whole rates meet at only a few phases (48 to 24 kHz: 1,
/// 24 to 16 kHz: 2, 44.1 to 24 kHz: 80), so their rows are exact. Rates that don't
/// (`maxExactPhases`) blend the two nearest of `blendedPhases` rows.
public struct Resampler: Sendable {
  public let inputRate: Double
  public let outputRate: Double
  /// Half the filter's span in input samples.
  let halfWidth: Int

  /// How the output point moves: exactly, in fractions of an input sample, or as a real number.
  enum Stepping: Equatable, Sendable {
    /// `outputRate / inputRate` in lowest terms: `phases / advance`.
    case exact(phases: Int, advance: Int)
    /// Input samples per output sample.
    case blended(step: Double)
  }
  let stepping: Stepping

  static let maxExactPhases = 512
  static let blendedPhases = 512
  /// Consumed input is dropped once there is this much of it, not at every small chunk.
  static let compactAfter = 4_096

  /// `taps` weights per phase, phase after phase. Empty when the rates are equal.
  private let table: [Float]
  private var taps: Int { 2 * halfWidth }

  /// Input not dropped yet, including the `halfWidth` samples before the next output point.
  private(set) var buffer: [Float]
  /// The input sample at or before the next output point, in `buffer` coordinates.
  private var center: Int
  /// How far past `center` that point is: in phases (`exact`) or in samples, 0..<1 (`blended`).
  private var phase = 0
  private var fraction = 0.0

  public init(from inputRate: Double, to outputRate: Double, zeroCrossings: Int = 16) {
    precondition(inputRate > 0 && outputRate > 0)
    self.inputRate = inputRate
    self.outputRate = outputRate
    // The filter's cutoff relative to the input Nyquist: 1 when upsampling, less the roll-off.
    let cutoff = min(1, outputRate / inputRate) * 0.95
    let halfWidth = Int((Double(zeroCrossings) / cutoff).rounded(.up))
    self.halfWidth = halfWidth
    let stepping = Self.stepping(from: inputRate, to: outputRate)
    self.stepping = stepping
    if inputRate == outputRate {
      table = []
    } else {
      switch stepping {
      case .exact(let phases, _):
        table = Self.table(rows: phases, phases: phases, halfWidth: halfWidth, cutoff: cutoff)
      case .blended:
        // One more row, a whole sample on, for the last phase to blend with.
        table = Self.table(rows: Self.blendedPhases + 1, phases: Self.blendedPhases, halfWidth: halfWidth, cutoff: cutoff)
      }
    }
    // Silence before the first sample, so the first output is centered on input sample 0.
    buffer = [Float](repeating: 0, count: halfWidth)
    center = halfWidth
  }

  public mutating func process(_ input: [Float]) -> [Float] {
    if inputRate == outputRate { return input }
    buffer.append(contentsOf: input)
    var output: [Float] = []
    output.reserveCapacity(Int(Double(input.count) * outputRate / inputRate) + 2)
    // Locals, so the loop doesn't touch `self` while its buffers are borrowed.
    let (halfWidth, taps) = (self.halfWidth, self.taps)
    var (center, phase, fraction) = (self.center, self.phase, self.fraction)
    buffer.withUnsafeBufferPointer { samples in
      table.withUnsafeBufferPointer { weights in
        guard let samplesBase = samples.baseAddress, let weightsBase = weights.baseAddress else { return }
        let end = samples.count - halfWidth
        switch stepping {
        case .exact(let phases, let advance):
          while center < end {
            output.append(Self.dot(samplesBase + (center - halfWidth + 1), weightsBase + phase * taps, taps))
            phase += advance
            center += phase / phases
            phase %= phases
          }
        case .blended(let step):
          while center < end {
            let from = samplesBase + (center - halfWidth + 1)
            let at = fraction * Double(Self.blendedPhases)
            let row = Int(at)
            let below = Self.dot(from, weightsBase + row * taps, taps)
            let above = Self.dot(from, weightsBase + (row + 1) * taps, taps)
            output.append(below + (above - below) * Float(at - Double(row)))
            fraction += step
            let whole = Int(fraction)
            center += whole
            fraction -= Double(whole)
          }
        }
      }
    }
    // Keep halfWidth samples of history behind the next output point.
    let drop = center - halfWidth
    if drop >= Self.compactAfter {
      buffer.removeFirst(drop)
      center -= drop
    }
    (self.center, self.phase, self.fraction) = (center, phase, fraction)
    return output
  }

  /// Whole rates whose ratio needs at most `maxExactPhases` phases step exactly.
  private static func stepping(from inputRate: Double, to outputRate: Double) -> Stepping {
    if let from = Int(exactly: inputRate), let to = Int(exactly: outputRate) {
      var (a, b) = (from, to)
      while b != 0 { (a, b) = (b, a % b) }
      if to / a <= maxExactPhases { return .exact(phases: to / a, advance: from / a) }
    }
    return .blended(step: inputRate / outputRate)
  }

  /// Row `r` weighs the input samples around an output point `r / phases` past one of them.
  private static func table(rows: Int, phases: Int, halfWidth: Int, cutoff: Double) -> [Float] {
    var table: [Float] = []
    table.reserveCapacity(rows * 2 * halfWidth)
    for row in 0..<rows {
      let fraction = Double(row) / Double(phases)
      for k in (1 - halfWidth)...halfWidth {
        // `k - fraction`: the distance from the output point, in input samples.
        table.append(Float(kernel(Double(k) - fraction, cutoff: cutoff, width: Double(halfWidth))))
      }
    }
    return table
  }

  private static func dot(_ a: UnsafePointer<Float>, _ b: UnsafePointer<Float>, _ count: Int) -> Float {
    #if canImport(Accelerate)
    var sum: Float = 0
    vDSP_dotpr(a, 1, b, 1, &sum, vDSP_Length(count))
    return sum
    #else
    var sum: Float = 0
    for i in 0..<count { sum += a[i] * b[i] }
    return sum
    #endif
  }

  /// Windowed sinc: cutoff·sinc(cutoff·t), tapered by a Blackman window over ±width.
  static func kernel(_ t: Double, cutoff: Double, width: Double) -> Double {
    guard abs(t) < width else { return 0 }
    let x = Double.pi * cutoff * t
    let sinc = x == 0 ? 1 : sin(x) / x
    let n = (t / width + 1) / 2  // 0…1 across the window
    let window = 0.42 - 0.5 * cos(2 * .pi * n) + 0.08 * cos(4 * .pi * n)
    return cutoff * sinc * window
  }
}

public enum PCM16 {
  /// Float samples in [-1, 1] to little-endian 16-bit PCM, clipped.
  public static func encode(_ samples: [Float]) -> Data {
    var data = Data(count: samples.count * 2)
    data.withUnsafeMutableBytes { raw in
      let out = raw.bindMemory(to: Int16.self)
      for (i, s) in samples.enumerated() {
        let scaled = (Double(s) * 32_767).rounded()
        out[i] = Int16(max(-32_768, min(32_767, scaled))).littleEndian
      }
    }
    return data
  }

  public static func decode(_ data: Data) -> [Int16] {
    let count = data.count / 2
    var samples = [Int16](repeating: 0, count: count)
    data.withUnsafeBytes { raw in
      for i in 0..<count {
        samples[i] = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))
      }
    }
    return samples
  }

  /// Averages interleaved channels to mono.
  public static func downmix(interleaved: UnsafeBufferPointer<Float>, channels: Int) -> [Float] {
    guard channels > 1 else { return Array(interleaved) }
    let frames = interleaved.count / channels
    var mono = [Float](repeating: 0, count: frames)
    let scale = 1 / Float(channels)
    for f in 0..<frames {
      var sum: Float = 0
      for ch in 0..<channels { sum += interleaved[f * channels + ch] }
      mono[f] = sum * scale
    }
    return mono
  }
}

/// Native-rate float audio in, the Realtime API's PCM16 24 kHz mono out.
public struct AudioConverter24k: Sendable {
  public static let outputRate = 24_000.0
  var resampler: Resampler

  public init(inputRate: Double) { resampler = Resampler(from: inputRate, to: Self.outputRate) }

  public var inputRate: Double { resampler.inputRate }

  public mutating func convert(mono: [Float]) -> Data { PCM16.encode(resampler.process(mono)) }
}

import CoreImage
import Foundation

guard CommandLine.arguments.count == 3 else {
    fatalError("Expected source and cleaned HEIC paths")
}
let source = URL(fileURLWithPath: CommandLine.arguments[1])
let cleaned = URL(fileURLWithPath: CommandLine.arguments[2])
let options: [CIImageOption: Any] = [.expandToHDR: true, .applyOrientationProperty: true]
guard let before = CIImage(contentsOf: source, options: options),
      let after = CIImage(contentsOf: cleaned, options: options) else {
    fatalError("Core Image could not decode an HDR HEIC")
}
print("Core Image HDR headroom \(before.contentHeadroom) -> \(after.contentHeadroom)")
guard before.contentHeadroom > 1,
      abs(before.contentHeadroom - after.contentHeadroom) < 0.000001,
      before.extent == after.extent else {
    fatalError("Apple HDR headroom or oriented dimensions changed")
}

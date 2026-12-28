import Testing
import UIKit

@testable import Gooko

struct AppIconTests {
    @Test("Every icon is in the app as a symbol: a missing one would be a blank button", arguments: AppIcon.allCases)
    func isSymbol(_ icon: AppIcon) throws {
        let image = try #require(UIImage(icon: icon))
        #expect(image.isSymbolImage)
    }
}

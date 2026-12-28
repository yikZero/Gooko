import CoreGraphics
import Testing

@testable import Gooko

@MainActor
struct HomeBarTests {
    @Test("A finger lifted off the bar, or slid off either end, opens nothing; one on it opens the icon under it")
    func lettingGo() {
        #expect(HomeBar.tab(at: CGPoint(x: 33, y: 26)) == .home)
        #expect(HomeBar.tab(at: CGPoint(x: 119, y: 26)) == .inbox)
        // A finger is not exact.
        #expect(HomeBar.tab(at: CGPoint(x: 119, y: -10)) == .inbox)
        #expect(HomeBar.tab(at: CGPoint(x: 119, y: -60)) == nil)
        #expect(HomeBar.tab(at: CGPoint(x: 119, y: 120)) == nil)
        #expect(HomeBar.tab(at: CGPoint(x: -80, y: 26)) == nil)
        #expect(HomeBar.tab(at: CGPoint(x: 240, y: 26)) == nil)
    }
}

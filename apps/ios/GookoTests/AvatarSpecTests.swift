import Foundation
import Testing
@testable import Gooko

@Suite("Avatars")
struct AvatarSpecTests {
    @Test("A broken path ends at the break instead of hanging the app")
    func brokenPathEnds() {
        #expect(
            SVGPathParser.parse("M0 0 L10 0 C10 5 5 10 0 10 Z").boundingBox
                == CGRect(x: 0, y: 0, width: 10, height: 10))
        for d in ["M0 0 L10 0 10 10 - Z", "M0 0 L10 0 10 10 . 5", "M0 0 L10 0 10 10 Z 3"] {
            #expect(SVGPathParser.parse(d).boundingBox == CGRect(x: 0, y: 0, width: 10, height: 10))
        }
    }

    @Test("An avatar is one AvatarSpec: each kind decodes, and an unknown one reads as the default")
    func decodesSpec() throws {
        func spec(_ json: String) throws -> AvatarSpec {
            try JSONDecoder().decode(AvatarSpec.self, from: Data(json.utf8))
        }
        #expect(try spec(#"{"kind":"image","fileId":"abc"}"#) == .image(fileId: "abc"))
        #expect(try spec(#"{"kind":"monogram"}"#) == .monogram)
        #expect(try spec(#"{"kind":"hologram"}"#) == .monogram)
        // A preset this app does not ship decodes, and shows the default.
        #expect(try spec(#"{"kind":"preset","id":"retired"}"#) == .preset("retired"))
        #expect(AvatarFace.of(.preset("retired"), isMain: false) == .initials)
        #expect(AvatarFace.of(.preset("retired"), isMain: true) == .asset("GookoAvatar"))
        #expect(AvatarFace.of(nil, isMain: true) == .asset("GookoAvatar"))
        #expect(AvatarFace.of(nil, isMain: false) == .initials)
        #expect(AvatarFace.of(.preset("gooko"), isMain: false) == .initials)
        #expect(AvatarFace.of(.image(fileId: "abc"), isMain: false) == .image("abc"))
    }

    @Test("Only Gooko's default picture is the app's icon: a notification leaves it out, never a chosen one")
    func defaultPictureIsTheAppIcon() {
        #expect(AvatarFace.of(nil, isMain: true).isAppIcon)
        #expect(AvatarFace.of(.preset("gooko"), isMain: true).isAppIcon)
        #expect(!AvatarFace.of(.image(fileId: "abc"), isMain: true).isAppIcon)
        #expect(!AvatarFace.of(nil, isMain: false).isAppIcon)
    }

    @Test("Assistants published by an earlier version of the app can still be read")
    func readsAssistantsPublishedEarlier() throws {
        let json = #"{"language":"en","assistants":[{"id":"main_a","name":"Gooko","avatar":"AA=="}]}"#
        let shared = try JSONDecoder().decode(SharedAssistants.self, from: Data(json.utf8))
        #expect(shared.assistants.map(\.id) == ["main_a"])
    }
}

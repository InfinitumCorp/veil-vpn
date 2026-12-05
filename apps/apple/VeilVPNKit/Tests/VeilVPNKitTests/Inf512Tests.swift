import XCTest
@testable import VeilVPNKit

final class Inf512Tests: XCTestCase {
    func testRoundTripAndPurposeBinding() throws {
        let m = Inf512.newMaster()
        let sealed = try Inf512.seal(Data("session-token".utf8), master: m, purpose: "session")
        XCTAssertTrue(Inf512.isSealed(sealed))
        XCTAssertEqual(try Inf512.open(sealed, master: m, purpose: "session"), Data("session-token".utf8))
        XCTAssertThrowsError(try Inf512.open(sealed, master: m, purpose: "wg-private"))
    }

    func testWrongKeyAndTamperFail() throws {
        let m = Inf512.newMaster()
        let sealed = try Inf512.seal(Data("x".utf8), master: m, purpose: "p")
        XCTAssertThrowsError(try Inf512.open(sealed, master: Inf512.newMaster(), purpose: "p"))
        for i in [0, 5, 10, 30, sealed.count - 1] {
            var t = sealed; t[i] ^= 1
            XCTAssertThrowsError(try Inf512.open(t, master: m, purpose: "p"), "byte \(i)")
        }
    }

    func testMasterMustBe64BytesAndNoncesDiffer() throws {
        XCTAssertThrowsError(try Inf512.seal(Data(), master: Data(count: 32), purpose: "p"))
        let m = Inf512.newMaster()
        let a = try Inf512.seal(Data("x".utf8), master: m, purpose: "p")
        let b = try Inf512.seal(Data("x".utf8), master: m, purpose: "p")
        XCTAssertNotEqual(a, b)
        XCTAssertNotEqual(a.subdata(in: 22..<34), b.subdata(in: 22..<34))
    }
}

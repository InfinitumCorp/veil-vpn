import Foundation
import Crypto

/// inf512-v1: 512-bit key material for data VEIL stores on Apple devices.
/// A 512-bit master (64 random bytes) -> HKDF-SHA-512 subkeys -> AES-256-GCM with a fresh random 96-bit nonce.
/// Envelope (same as the Node, extension and Android code): "INF5" | 1 | 1 (GCM) | salt16 | nonce12 | ciphertext | tag16.
/// There is no "AES-512": the cipher is AES-256 and the 512 bits are key material.
public enum Inf512 {
    public enum Failure: Error, Equatable { case badMaster, badEnvelope, authenticationFailed }

    static let magic = Data("INF5".utf8)
    static let headerLength = 4 + 1 + 1 + 16 + 12

    public static func newMaster() -> Data {
        Data((0..<64).map { _ in UInt8.random(in: .min ... .max) })
    }

    public static func isSealed(_ data: Data) -> Bool {
        data.count > headerLength && data.prefix(4) == magic
    }

    private static func info(_ purpose: String) -> Data { Data("inf512-v1|veil-vpn-apple|\(purpose)|".utf8) }

    private static func key(master: Data, salt: Data, purpose: String) throws -> SymmetricKey {
        guard master.count == 64 else { throw Failure.badMaster }
        return HKDF<SHA512>.deriveKey(inputKeyMaterial: SymmetricKey(data: master), salt: salt, info: info(purpose), outputByteCount: 32)
    }

    public static func seal(_ plain: Data, master: Data, purpose: String) throws -> Data {
        let salt = Data((0..<16).map { _ in UInt8.random(in: .min ... .max) })
        let nonce = AES.GCM.Nonce()
        let head = magic + Data([1, 1]) + salt + Data(nonce)
        let box = try AES.GCM.seal(plain, using: key(master: master, salt: salt, purpose: purpose), nonce: nonce,
                                   authenticating: head + info(purpose))
        return head + box.ciphertext + box.tag
    }

    public static func open(_ sealed: Data, master: Data, purpose: String) throws -> Data {
        let b = Data(sealed)   // normalise indices
        guard isSealed(b), b[4] == 1, b[5] == 1, b.count >= headerLength + 16 else { throw Failure.badEnvelope }
        let head = b.prefix(headerLength)
        let salt = b.subdata(in: 6..<22)
        do {
            let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: b.subdata(in: 22..<34)),
                                            ciphertext: b.subdata(in: headerLength..<(b.count - 16)),
                                            tag: b.suffix(16))
            return try AES.GCM.open(box, using: key(master: master, salt: salt, purpose: purpose),
                                    authenticating: Data(head) + info(purpose))
        } catch Failure.badMaster {
            throw Failure.badMaster
        } catch {
            throw Failure.authenticationFailed
        }
    }
}

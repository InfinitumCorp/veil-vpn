package com.wireguard.config
import com.wireguard.crypto.Key
import com.wireguard.crypto.KeyPair
import java.net.InetAddress
class InetNetwork { companion object { fun parse(s: String) = InetNetwork() } }
class Interface { class Builder { fun setKeyPair(k: KeyPair) = this; fun addAddress(a: InetNetwork) = this; fun addDnsServer(a: InetAddress) = this; fun excludeApplication(s: String) = this; fun build() = Interface() } }
class Peer(val publicKey: Key) { class Builder { fun parsePublicKey(s: String) = this; fun parseEndpoint(s: String) = this; fun parseAllowedIPs(s: String) = this; fun setPersistentKeepalive(n: Int) = this; fun build() = Peer(Key()) } }
class Config { class Builder { fun setInterface(i: Interface) = this; fun addPeer(p: Peer) = this; fun build() = Config() } }

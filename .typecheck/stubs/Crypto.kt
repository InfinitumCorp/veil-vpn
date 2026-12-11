package com.wireguard.crypto
class Key { fun toBase64() = ""; companion object { fun fromBase64(s: String) = Key() } }
class KeyPair() { constructor(k: Key) : this(); val publicKey = Key(); val privateKey = Key() }

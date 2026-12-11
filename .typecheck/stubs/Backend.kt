package com.wireguard.android.backend
import android.content.Context
import com.wireguard.config.Config
import com.wireguard.crypto.Key
interface Tunnel { enum class State { UP, DOWN }; fun getName(): String; fun onStateChange(newState: State) }
class PeerStats { fun latestHandshakeEpochMillis(): Long = 0 }
class Statistics { fun totalRx(): Long = 0; fun totalTx(): Long = 0; fun peer(k: Key): PeerStats? = null }
class GoBackend(c: Context) {
    fun setState(t: Tunnel, s: Tunnel.State, c: Config?): Tunnel.State = s
    fun getState(t: Tunnel): Tunnel.State = Tunnel.State.UP
    fun getStatistics(t: Tunnel) = Statistics()
}

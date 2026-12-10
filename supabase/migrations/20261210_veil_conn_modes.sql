-- conns.mode was limited to 'proxy' and 'wireguard' when those were the only protocols. The control
-- API now also records amneziawg, ikev2, openvpn, vless, vless-ws, shadowsocks and shadowsocks-ws,
-- and the old check refused those connections on Postgres. The API validates the mode itself
-- (control/core.js, MODES), so the column needs no list of its own.
alter table veil_vpn.conns drop constraint if exists conns_mode_check;

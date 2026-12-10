-- WireGuard keys now carry the end of their lease, so finished rows can be deleted and their
-- tunnel addresses reused, and `manual` marks 7-day set-ups for other devices, which a
-- disconnect on this device must leave alone.
-- Until this is applied the control API logs a warning and runs without the cap and the clean-up.
alter table veil_vpn.wg_peers add column if not exists exp bigint not null default 0;   -- epoch ms
alter table veil_vpn.wg_peers add column if not exists manual integer not null default 0;
create index if not exists wg_peers_sid on veil_vpn.wg_peers (sid);
-- Rows from before this change have no known end. The longest lease was 7 days.
update veil_vpn.wg_peers set exp = (extract(epoch from now()) * 1000)::bigint + 7 * 86400000 where exp = 0;

-- inf512-v1 at-rest encryption (2026-12-06): wallets move to AES-256-GCM envelopes
-- (control/atrest.js, see SECURITY-ENCRYPTION.md). The address itself becomes opaque in
-- `wallet`; a keyed hash column carries equality lookups and de-duplication instead.
-- Existing plaintext rows keep working: reads treat non-INF5 values as legacy plaintext,
-- and rows are re-sealed the next time that session saves or claims its wallet.
alter table veil_vpn.sessions add column if not exists wallet_tag text;
alter table veil_vpn.payouts  add column if not exists wallet_tag text;

create index if not exists sessions_wallet_tag on veil_vpn.sessions (wallet_tag);
create index if not exists payouts_wallet_tag  on veil_vpn.payouts  (wallet_tag);

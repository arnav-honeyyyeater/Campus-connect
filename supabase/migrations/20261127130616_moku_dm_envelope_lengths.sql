alter table public.dm_identities drop constraint dm_identities_backup_ciphertext_check;
alter table public.dm_identities add constraint dm_identities_backup_ciphertext_check
  check (length(backup_ciphertext) between 100 and 1024 and backup_ciphertext ~ '^[A-Za-z0-9_-]+$');

alter table public.dm_messages drop constraint dm_messages_ciphertext_check;
alter table public.dm_messages add constraint dm_messages_ciphertext_check
  check (length(ciphertext) between 23 and 10688 and ciphertext ~ '^[A-Za-z0-9_-]+$');

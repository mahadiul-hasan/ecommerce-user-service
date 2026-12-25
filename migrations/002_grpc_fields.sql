-- Proto fields that Phase 1 domain/DB did not have (user.proto):
-- UserProfile.email / avatar_url and Address division/area/street_address.
-- Legacy line1/line2/city columns stay for backwards compatibility.
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE addresses ADD COLUMN IF NOT EXISTS division TEXT NOT NULL DEFAULT '';
ALTER TABLE addresses ADD COLUMN IF NOT EXISTS area TEXT NOT NULL DEFAULT '';
ALTER TABLE addresses ADD COLUMN IF NOT EXISTS street_address TEXT NOT NULL DEFAULT '';
UPDATE addresses SET street_address = line1 WHERE street_address = '';
UPDATE addresses SET area = COALESCE(line2, '') WHERE area = '';
UPDATE addresses SET division = city WHERE division = '';

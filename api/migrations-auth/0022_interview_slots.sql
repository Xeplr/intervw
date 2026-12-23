-- THE TIME A CANDIDATE CHOOSES FOR A LIVE INTERVIEW (2026-12-23): the
-- interview_slot form, filled in by the candidate from the link of a
-- "Live on Google Meet" interview (routes/candidateForm.js — that link's own
-- gate allows its save; nothing here is for the candidate). The company reads
-- it on the candidate's round and sends the Google Meet invite from there.
--
-- The factory's record routes for these two screens only (@xeplr/factory
-- README "One form's records"), mapped to Recruiter and CompanyAdmin like the
-- other hiring forms (0009_hiring_roles.sql, 0021_candidate_profiles.sql).
-- Insert-if-absent, so a re-run adds nothing twice.

INSERT INTO "apis" (id, name, "apiGroup", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), op.name || ': ' || s.screen, op."group", true, '*', now(), now()
FROM (VALUES ('interview_slot_edit'), ('interview_slot_list')) AS s(screen)
CROSS JOIN (VALUES ('List factory records', 'factory:view'), ('Get factory record', 'factory:view'),
                   ('Save factory record', 'factory:write'), ('Delete factory record', 'factory:write')) AS op(name, "group")
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a.name = op.name || ': ' || s.screen);

INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM "roles" r CROSS JOIN "apis" a
WHERE r.name IN ('Recruiter', 'CompanyAdmin')
  AND a.name ~ '^(List|Get|Save|Delete) factory record(s)?: interview_slot_(edit|list)$'
  AND NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."roleId" = r.id AND m."apiId" = a.id);

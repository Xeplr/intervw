-- hirix_email_0005_choose_slot.sql — the CHOOSE YOUR INTERVIEW TIME EMAIL every
-- company starts from (the product's own: mtId1 = mtId2 = '*'), 2026-12-23.
-- Sent as the invitation of a "Live on Google Meet" interview (the interview's
-- Round type) — usually the next round, sent by the Next round result: it
-- tells the candidate they moved on to a live technical interview and links
-- to their own page, where they pick the date and time that suits them
-- (screens/interview_slot). The Google Meet link goes later, in the
-- "Google Meet interview" email (hirix_email_0006). Same values as the
-- "Interview invitation" email, plus the interview's name. Insert-if-absent,
-- so a re-run never puts back wording someone changed.

INSERT INTO "email_templates" (id, name, description, subject, variables, document, "isActive", "mtId1", "mtId2", "recordCreatedDate")
SELECT substr(md5(random()::text), 1, 24), 'Choose interview slot', 'The invitation of a "Live on Google Meet" interview: congratulations, and a link to choose the date and time of the live interview.',
  'Congratulations — choose a time for your next interview with {{companyName}}',
  '[{"name":"name","description":"The candidate''s name","required":true},{"name":"companyName","description":"Your company''s name","required":true},{"name":"interviewName","description":"The live interview they are invited to","required":false},{"name":"link","description":"The candidate''s own link to choose a date and time","required":true},{"name":"validUntil","description":"The day the link stops working","required":true},{"name":"message","description":"The rollout''s message (may be empty)","required":false}]'::jsonb,
  '{"kind":"xeplr-email","version":1,"id":"choose_interview_slot","name":"Choose interview slot","subject":"Congratulations — choose a time for your next interview with {{companyName}}","preheader":"You are selected for the next technical round. Choose a date and time.","blocks":[{"id":"b1","type":"text","props":{"text":"Dear {{name}},"}},{"id":"b2","type":"text","props":{"text":"Congratulations! You have been selected for the next technical round.\n\nThis round is a live virtual interview on Google Meet with our team. Please choose the date and time that suit you best."}},{"id":"b2m","type":"text","props":{"text":"{{message}}"}},{"id":"b3","type":"button","props":{"label":"Choose date & time","href":"{{link}}"}},{"id":"b4","type":"text","props":{"text":"Please choose before {{validUntil}}. Once you have chosen, we will email you the Google Meet link and a calendar invite for that time."}},{"id":"b5","type":"text","props":{"text":"Best regards,\n{{companyName}} Hiring Team"}}]}'::jsonb,
  true, '*', '*', now()
WHERE NOT EXISTS (SELECT 1 FROM "email_templates" WHERE name = 'Choose interview slot' AND "mtId1" = '*' AND "mtId2" = '*' AND "isActive");

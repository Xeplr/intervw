-- hirix_email_0004_office_interview.sql — the OFFICE INTERVIEW EMAIL every
-- company starts from (the product's own: mtId1 = mtId2 = '*'), 2026-12-22.
-- Sent to ONE candidate whose result is Selected, from the "Invite to office
-- interview" button on their round (screens/candidate, candidateAction
-- 'send_office_interview'): an in-person interview, no link and no questions.
-- The date, time, venue and note are typed when the button is pressed. A
-- company that changes it in Email templates gets its own copy; this row stays
-- everyone else's. Insert-if-absent, so a re-run never puts back wording
-- someone changed.

INSERT INTO "email_templates" (id, name, description, subject, variables, document, "isActive", "mtId1", "mtId2", "recordCreatedDate")
SELECT substr(md5(random()::text), 1, 24), 'Office interview', 'Sent to one Selected candidate from the "Invite to office interview" button: the date, time and place of an in-person interview.',
  'In-person interview with {{companyName}}',
  '[{"name":"name","description":"The candidate''s name","required":true},{"name":"companyName","description":"Your company''s name","required":true},{"name":"interviewName","description":"The interview they gave","required":true},{"name":"date","description":"The day of the office interview","required":true},{"name":"time","description":"The time of the office interview","required":true},{"name":"venue","description":"Where it is: the office address","required":true},{"name":"note","description":"Anything else to tell them (may be empty)","required":false}]'::jsonb,
  '{"kind":"xeplr-email","version":1,"id":"office_interview","name":"Office interview","subject":"In-person interview with {{companyName}}","preheader":"You are invited to an in-person interview.","blocks":[{"id":"b1","type":"text","props":{"text":"Dear {{name}},"}},{"id":"b2","type":"text","props":{"text":"Congratulations! You have been selected after your interview for {{interviewName}}, and we would like to meet you in person."}},{"id":"b3","type":"text","props":{"text":"Date: {{date}}\nTime: {{time}}\nVenue: {{venue}}"}},{"id":"b4","type":"text","props":{"text":"{{note}}"}},{"id":"b5","type":"text","props":{"text":"Please bring a copy of your resume and a photo ID."}},{"id":"b6","type":"text","props":{"text":"Best regards,\n{{companyName}} Hiring Team"}}]}'::jsonb,
  true, '*', '*', now()
WHERE NOT EXISTS (SELECT 1 FROM "email_templates" WHERE name = 'Office interview' AND "mtId1" = '*' AND "mtId2" = '*' AND "isActive");

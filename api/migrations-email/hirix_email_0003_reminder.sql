-- hirix_email_0003_reminder.sql — the INTERVIEW REMINDER every company starts
-- from (the product's own: mtId1 = mtId2 = '*'). Sent by the rollout's
-- "Remind" button (screens/interview_rollout, remindRollout) to those who have
-- not started, with their same link. A company that changes it in Email
-- templates gets its own copy (@xeplr/email 1.3); this row stays everyone
-- else's. Same values as the invitation. Insert-if-absent, so a re-run adds
-- nothing and never puts back wording someone changed.

INSERT INTO "email_templates" (id, name, description, subject, variables, document, "isActive", "mtId1", "mtId2", "recordCreatedDate")
SELECT substr(md5(random()::text), 1, 24), 'Interview reminder', 'Sent from a rollout''s "Remind" button to each candidate who has not started, with their same link.',
  'Reminder: your interview with {{companyName}}',
  '[{"name":"name","description":"The candidate''s name","required":true},{"name":"companyName","description":"Your company''s name","required":true},{"name":"link","description":"The candidate''s own interview link","required":true},{"name":"validUntil","description":"The day the link stops working","required":true},{"name":"message","description":"The reminder''s note, or the rollout''s message (may be empty)","required":false}]'::jsonb,
  '{"kind":"xeplr-email","version":1,"id":"interview_reminder","name":"Interview reminder","subject":"Reminder: your interview with {{companyName}}","preheader":"Your interview is still waiting for you.","blocks":[{"id":"b1","type":"text","props":{"text":"Dear {{name}},"}},{"id":"b2","type":"text","props":{"text":"This is a friendly reminder that your interview with {{companyName}} is still waiting for you.\n\nPlease complete it using the link below before it expires."}},{"id":"b2m","type":"text","props":{"text":"{{message}}"}},{"id":"b3","type":"button","props":{"label":"Start your interview","href":"{{link}}"}},{"id":"b4","type":"text","props":{"text":"This link is valid until {{validUntil}}."}},{"id":"b5","type":"text","props":{"text":"Best regards,\n{{companyName}} Hiring Team"}}]}'::jsonb,
  true, '*', '*', now()
WHERE NOT EXISTS (SELECT 1 FROM "email_templates" WHERE name = 'Interview reminder' AND "mtId1" = '*' AND "mtId2" = '*' AND "isActive");

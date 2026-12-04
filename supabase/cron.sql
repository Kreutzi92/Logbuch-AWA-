-- Jede Minute die Push-Funktion anstoßen. __URL__ und __SECRET__ werden beim Einrichten ersetzt.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('bagger-push') where exists (select 1 from cron.job where jobname = 'bagger-push');
select cron.schedule('bagger-push', '* * * * *', $$
  select net.http_post(
    url := '__URL__/functions/v1/push',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','__SECRET__'),
    body := '{}'::jsonb, timeout_milliseconds := 20000)
$$);

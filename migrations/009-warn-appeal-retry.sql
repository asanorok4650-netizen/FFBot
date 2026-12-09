-- /warn の異議申し立て: 申し立て中ロールを外せなかったときの、次に試す時刻(ms)
-- 権限不足などで外せないとき、毎分やり直さず1時間おきに試すため(timeout_until は却下のときのタイムアウトに使うので、ずらさない)
ALTER TABLE warn_appeals ADD COLUMN role_retry_at INTEGER;

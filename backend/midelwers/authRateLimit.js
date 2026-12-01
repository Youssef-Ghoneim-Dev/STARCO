// A deliberately forgiving safeguard for the small set of public auth routes.
// It is per running instance, so it never replaces edge/WAF protection, but it
// stops repeated guessing without making normal sign-in attempts unpleasant.
const attempts = new Map();

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 12;

const clientIp = (req) => String(req.headers["x-forwarded-for"] || req.ip || "unknown")
    .split(",")[0]
    .trim();

const trimExpired = (now) => {
    for (const [key, entry] of attempts) {
        if (now - entry.startedAt >= WINDOW_MS) attempts.delete(key);
    }
};

const authRateLimit = (req, res, next) => {
    const now = Date.now();
    trimExpired(now);
    const key = `${clientIp(req)}:${req.path}`;
    const entry = attempts.get(key) || { startedAt: now, count: 0 };

    if (now - entry.startedAt >= WINDOW_MS) {
        entry.startedAt = now;
        entry.count = 0;
    }
    entry.count += 1;
    attempts.set(key, entry);

    if (entry.count > MAX_ATTEMPTS) {
        res.setHeader("Retry-After", Math.ceil((WINDOW_MS - (now - entry.startedAt)) / 1000));
        return res.status(429).json({
            status: "error",
            message: "محاولات كثيرة في وقت قصير. انتظر قليلًا ثم حاول مرة أخرى.",
        });
    }
    next();
};

module.exports = authRateLimit;

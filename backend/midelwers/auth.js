const jwt = require("jsonwebtoken");
module.exports = (req, res, next) => {
    if (req.headers.authorization) {
        const auth_token = req.headers.authorization.split(" ")[1];
        jwt.verify(auth_token, process.env.TOKEN_KEY, (error, decodedToken) => {
            if (error) {
                return res.status(401).json({
                    status: "error",
                    message: "انتهت جلسة الدخول أو لم تعد صالحة. سجّل الدخول مرة أخرى."
                })
            }
            else {
                req.decodedToken = decodedToken
                next()
            }
        });
    } else {
        return res.status(403).json({
            status: "error",
            message: "يلزم تسجيل الدخول أولًا."
        })
    }
}

require("dotenv").config();
// Dashboard snapshots follow the company's working day rather than Vercel's UTC clock.
process.env.TZ = process.env.TIME_ZONE || "Africa/Cairo";

const express = require("express");
const app = express();
const port = process.env.PORT || 3000;

const baseUrl = "/api/v1/";

const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");

const usersrouter = require("./routers/users");
const clientsrouter = require("./routers/clients");
const systemConfiguration = require("./routers/systemConfiguration");
const projectsrouter = require("./routers/projects");
const panelsRouter = require("./routers/panelsRoot");
const whatsapprouter = require("./routers/whatsapp");
const dashboardRouter = require("./routers/dashboard");
const productionWorkflowRouter = require("./routers/productionWorkflow");
const notificationsRouter = require("./routers/notifications");
const { captureAfterSuccessfulMutation, trackDashboardRequest } = require("./services/dashboardStatistics");
const ensureUserIndexes = require("./DB/ensureUserIndexes");
const erwhandling = require("./midelwers/Handeling error");

// Only the deployed web app and the known local development servers are
// allowed to make browser requests to this API. Requests without an Origin
// are internal/server-to-server and do not need CORS.
const localDevelopmentOrigins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5000",
    "http://127.0.0.1:5000",
];
const allowedOrigins = new Set(
    [
        ...String(process.env.FRONTEND_ORIGIN || "https://starco-pricing.vercel.app").split(","),
        ...localDevelopmentOrigins,
    ]
        .map((origin) => origin.trim().replace(/\/$/, ""))
        .filter(Boolean),
);

const corsOptions = {
    origin(origin, callback) {
        if (!origin || allowedOrigins.has(String(origin).replace(/\/$/, ""))) {
            return callback(null, true);
        }
        return callback(new Error("This origin is not allowed."));
    },
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    exposedHeaders: ["x-auth-token"],
};

app.set("trust proxy", 1);
app.use(express.json({
    verify: (req, res, buffer) => {
        if (req.url.startsWith(`${baseUrl}whatsapp/webhook`)) {
            req.rawBody = Buffer.from(buffer);
        }
    }
}));
app.use(cors(corsOptions));
app.use(helmet());
app.use(morgan("dev"));
app.use(baseUrl, trackDashboardRequest);

app.use("/uploads", express.static("uploads"));

process.on("uncaughtException", (error) => {
    console.log("uncaughtException ::", error);
});
app.get("/", (req, res) => {
    res.send(`Backend is running 🚀`);
});
app.use(`${baseUrl}users`, usersrouter);
app.use(`${baseUrl}clients`, clientsrouter);
app.use(`${baseUrl}system`, systemConfiguration);
app.use(`${baseUrl}projects`, captureAfterSuccessfulMutation);
app.use(`${baseUrl}clients`, captureAfterSuccessfulMutation);
app.use(`${baseUrl}projects`, projectsrouter);
app.use(`${baseUrl}panels`, panelsRouter);
app.use(`${baseUrl}whatsapp`, whatsapprouter);
app.use(`${baseUrl}dashboard`, dashboardRouter);
app.use(`${baseUrl}production-workflow`, productionWorkflowRouter);
app.use(`${baseUrl}notifications`, notificationsRouter);
app.use(erwhandling);
const mongoose = require("mongoose")
async function startServer() {
    try {
        await mongoose.connect(process.env.DATABASE_URL);
        await ensureUserIndexes();
        console.log("MongoDB Connected");

        app.listen(port, () => {
            console.log(`App is running on port ${port}`);
        });
    } catch (err) {
        console.error(err);
    }
}

startServer();

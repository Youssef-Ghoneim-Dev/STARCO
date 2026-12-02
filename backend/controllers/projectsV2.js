const crypto = require("crypto");
const projects = require("../models/projects");
const panels = require("../models/panels");
const counters = require("../models/counters");
const users = require("../models/users");
const whatsappMessages = require("../models/whatsappMessages");
const notifications = require("../models/notifications");
const clients = require("../models/clients");
const systemConfiguration = require("../models/systemConfiguration");
const { compareClientNames } = require("../utils/clientNameSimilarity");
const {
    sendNewProjectAssigned,
    sendProjectCompletedPreview,
} = require("../services/projectWhatsappNotifications");
const {
    downloadStoredFile,
    deleteStoredFile,
    createObjectKey,
    createUploadUrl,
    createDownloadUrl,
    getVerifiedStoredFile,
    readStoredFileHeader,
    MAX_SINGLE_PART_UPLOAD_BYTES,
} = require("../services/r2Storage");
const {
    isDeclaredMediaAllowed,
    hasMatchingMediaSignature,
} = require("../services/mediaFileValidation");
const jwt = require("jsonwebtoken");
const {
    createInternalNotifications,
} = require("../services/internalNotifications");
const {
    currentProductionStageDueAt,
} = require("../utils/productionStageSchedule");
const {
    DRAWING_ENGINEER_ROLES,
    PRODUCTION_CONTROL_ROLES,
    PRODUCTION_EXECUTION_REFERENCE_ROLES,
    SUPERVISOR_STAGE_BY_ROLE,
    isDrawingEngineer,
    isProductionController,
    isProductionViewer,
    isProductionSupervisor,
} = require("../utils/roles");

const sameId = (a, b) => String(a || "") === String(b || "");
const isOwner = (user) => user?.role === "OwnerManager";
const isEngineer = (user) => isDrawingEngineer(user);
const isMarketer = (user) => user?.role === "Marketer";
const productionVisibleStatuses = [
    "executionPdfReady",
    "executionConfirmed",
    "manufacturingFilesPending",
    "manufacturingFilesReady",
    "pendingLaserDownload",
    "laser",
    "manufacturing",
    "painting",
    "assembly",
    "completed",
];
const productionStatusesFor = (user) =>
    isProductionController(user)
        ? productionVisibleStatuses
        : SUPERVISOR_STAGE_BY_ROLE[user?.role] || null;
const isProductionRestrictedViewer = (user) =>
    isProductionViewer(user) && user?.role !== "FullEngineer";
const canViewProductionReferences = (user) =>
    PRODUCTION_EXECUTION_REFERENCE_ROLES.includes(user?.role);
const publicExecutionPdf = (value, status, includeReference) => ({
    status,
    readyAt: value?.readyAt,
    skipped: Boolean(value?.skipped),
    ...(includeReference
        ? {
            steelThickness: value?.steelThickness,
            design: value?.design || {},
            files: (value?.files || []).map((file) => ({
                _id: file._id,
                fileName: file.fileName,
                mimeType: file.mimeType,
                fileSize: file.fileSize,
                purpose: file.purpose,
                uploadedAt: file.uploadedAt,
            })),
        }
        : { files: [] }),
});
const whatsappFailureReason = (row) => {
    const error = row?.rawPayload?.errors?.[0];
    if (!error) return "لم ترسل Meta سببًا تفصيليًا.";
    const code = error.code ? `#${error.code}` : "";
    const details =
        error.error_data?.details || error.message || error.title || "فشل التسليم";
    return `${code} ${details}`.trim();
};
const canSeeProject = (user, project) =>
    isOwner(user) ||
    (isMarketer(user)
        ? sameId(project.marketingId, user._id)
        : project.status !== "draft");
const hydrate = async (project, includeDeleted = false, viewer = null) => {
    const object = project.toObject ? project.toObject() : project;
    const allProjectPanels = await panels.find({
        projectId: project._id,
        ...(includeDeleted ? {} : { isDeleted: false }),
    });
    const allowedProductionStatuses = isProductionRestrictedViewer(viewer)
        ? productionStatusesFor(viewer)
        : null;
    const projectPanels = allProjectPanels.filter((panel) => {
        if (
            allowedProductionStatuses &&
            !allowedProductionStatuses.includes(panel.status)
        )
            return false;
        const viewerOwnsPanelDraft =
            (isMarketer(viewer) || isOwner(viewer)) &&
            panel.marketingEditSession?.active &&
            sameId(panel.marketingEditSession?.openedBy, viewer?._id);
        if (viewerOwnsPanelDraft && panel.marketingDraftDeleted) return false;
        if (
            panel.status === "draft" &&
            object.status !== "draft" &&
            !viewerOwnsPanelDraft
        )
            return false;
        return true;
    });
    const [marketer, engineerRows] = await Promise.all([
        object.marketingId
            ? users.select_one({ _id: object.marketingId, isDeleted: false })
            : null,
        users.selectall({
            _id: {
                $in: projectPanels.map((panel) => panel.engineerId).filter(Boolean),
            },
            isDeleted: false,
        }),
    ]);
    const engineerMap = new Map(
        engineerRows.map((user) => [
            String(user._id),
            { _id: user._id, name: user.name },
        ]),
    );
    const visiblePanels = projectPanels.map((panel) => {
        const storedValue = panel.toObject?.() || panel;
        const viewerOwnsPanelDraft =
            (isMarketer(viewer) || isOwner(viewer)) &&
            storedValue.marketingEditSession?.active &&
            sameId(storedValue.marketingEditSession?.openedBy, viewer?._id);
        const value =
            viewerOwnsPanelDraft && storedValue.marketingDraft
                ? { ...storedValue, ...storedValue.marketingDraft }
                : storedValue;
        const safeValue = { ...value };
        delete safeValue.marketingDraft;
        delete safeValue.marketingDraftDeleted;
        const executionStatuses = [
            "executionPdfRequested",
            "executionPdfReady",
            "executionConfirmed",
            "manufacturingFilesPending",
            "manufacturingFilesReady",
            "pendingLaserDownload",
            "laser",
            "manufacturing",
            "painting",
            "assembly",
            "completed",
        ];
        const executionStatus =
            value.status === "executionPdfRequested"
                ? "requested"
                : value.status === "executionPdfReady"
                    ? "ready"
                    : executionStatuses.includes(value.status)
                        ? "confirmed"
                        : "notRequested";
        const manufacturingStatus =
            value.status === "manufacturingFilesPending"
                ? "awaitingFiles"
                : ["manufacturingFilesReady", "pendingLaserDownload"].includes(
                    value.status,
                )
                    ? "filesReady"
                    : [
                        "laser",
                        "manufacturing",
                        "painting",
                        "assembly",
                        "completed",
                    ].includes(value.status)
                        ? "downloadedToLaser"
                        : "notStarted";
        const productionStages = (value.manufacturing?.stages || []).map(
            (stage) => ({
                ...stage,
                key:
                    stage.key === "pendingLaserDownload"
                        ? "awaitingLaserDownload"
                        : stage.key,
            }),
        );
        const productionHistory = (value.statusHistory || [])
            .filter(
                (entry) =>
                    entry.action === "productionNotesUpdated" ||
                    String(entry.action || "").startsWith("stage:"),
            )
            .map((entry) => {
                const action =
                    entry.action === "productionNotesUpdated"
                        ? "notes"
                        : String(entry.action).split(":")[1];
                return {
                    action,
                    stageKey:
                        (entry.stageKey || entry.from) === "pendingLaserDownload"
                            ? "awaitingLaserDownload"
                            : entry.stageKey || entry.from,
                    reason: entry.reason || (action === "delayed" ? entry.note : ""),
                    details: entry.details || "",
                    notes:
                        action === "notes"
                            ? entry.details || entry.note || ""
                            : entry.note || "",
                    actorName: entry.actorName || "",
                    actorRole: entry.actorRole || "",
                    createdAt: entry.createdAt,
                };
            });
        const marketerThickness = value.marketerData?.thickness || [];
        const pricingThickness = value.pricing?.thickness || [];
        const pricingCopper = value.pricing?.copper || {};
        const marketerCopper = value.marketerData?.copperDetails || {};
        const copper = Object.keys(pricingCopper).length
            ? pricingCopper
            : {
                enabled: Boolean(value.marketerData?.hasCopper),
                main: { optionKey: marketerCopper.mainKey || "" },
                branches: (Array.isArray(marketerCopper.branchGroups)
                    ? marketerCopper.branchGroups
                    : []
                ).map((group, index) => ({
                    branchId: group.id || `marketer-branch-${index}`,
                    branchGroupId: group.id || `marketer-branch-${index}`,
                    optionKey: group.optionKey || "",
                    direction: "one",
                    barCount: 1,
                    quantity: Math.max(1, Number(group.count || group.quantity) || 1),
                })),
            };
        const withEngineer = {
            ...safeValue,
            ...(value.marketerData || {}),
            ...(value.pricing || {}),
            copper,
            thickness:
                viewerOwnsPanelDraft && marketerThickness.length
                    ? marketerThickness
                    : pricingThickness.length
                        ? pricingThickness
                        : marketerThickness,
            panelId: value._id,
            assignedEngineer: engineerMap.get(String(panel.engineerId)) || null,
            deliverySchedule: {
                ...(value.deliverySchedule || {}),
                currentStageDueAt: currentProductionStageDueAt(value),
            },
            executionPdf: { ...(value.executionPdf || {}), status: executionStatus },
            manufacturing: {
                ...(value.manufacturing || {}),
                status: manufacturingStatus,
                currentStage:
                    productionStages.find((stage) => stage.status === "active")?.key ||
                    "",
                productionStages,
                productionHistory,
            },
        };
        if (
            isMarketer(viewer) &&
            !object.previewGeneratedAt &&
            value.status === "quoteCompleted" &&
            !viewerOwnsPanelDraft
        ) {
            const hidden = {
                ...withEngineer,
                status: "pricing",
                quoteStatus: "inProgress",
                quotePublicationPending: true,
                quoteCompletedAt: null,
                executionPdf: { status: "notRequested", files: [] },
                manufacturing: {
                    status: "notStarted",
                    files: [],
                    productionStages: [],
                    productionHistory: [],
                },
            };
            [
                "pricing",
                "dimensions",
                "parts",
                "prices",
                "copper",
                "statusHistory",
            ].forEach((key) => delete hidden[key]);
            return hidden;
        }
        if (!isProductionRestrictedViewer(viewer)) return withEngineer;
        const allowedStatuses = SUPERVISOR_STAGE_BY_ROLE[viewer.role] || [
            "pendingLaserDownload",
            "laser",
            "manufacturing",
            "painting",
            "assembly",
        ];
        const allowedStageKeys = new Set(
            allowedStatuses.map((status) =>
                ["manufacturingFilesReady", "pendingLaserDownload"].includes(status)
                    ? "awaitingLaserDownload"
                    : status,
            ),
        );
        const includeReferences = canViewProductionReferences(viewer);
        const marketerData = includeReferences ? value.marketerData || {} : {};
        return {
            _id: value._id,
            panelId: value._id,
            projectId: value.projectId,
            panelCode: value.panelCode,
            sequence: value.sequence,
            panelName: value.panelName,
            productionQuantity: value.productionQuantity,
            productionQuantityConfirmedAt: value.productionQuantityConfirmedAt,
            ...(includeReferences ? { marketerData, ...marketerData } : {}),
            status: value.status,
            deliverySchedule: withEngineer.deliverySchedule,
            executionPdf: publicExecutionPdf(
                value.executionPdf,
                executionStatus,
                includeReferences,
            ),
            manufacturing: {
                status: manufacturingStatus,
                currentStage:
                    productionStages.find((stage) => stage.status === "active")?.key ||
                    "",
                files: [
                    "ProductionManager",
                    "ProductionEngineer",
                    "LaserSupervisor",
                ].includes(viewer.role)
                    ? value.manufacturing?.files || []
                    : [],
                engineerNotes: [
                    "ProductionManager",
                    "ProductionEngineer",
                    "LaserSupervisor",
                ].includes(viewer.role)
                    ? value.manufacturing?.engineerNotes || ""
                    : "",
                productionNotes: value.manufacturing?.productionNotes || "",
                productionStages: productionStages.filter((stage) =>
                    allowedStageKeys.has(stage.key),
                ),
                productionHistory: productionHistory
                    .filter((entry) => allowedStageKeys.has(entry.stageKey))
                    .map((entry) => ({
                        action: entry.action,
                        stageKey: entry.stageKey,
                        reason: entry.reason,
                        details: entry.details,
                        notes: entry.notes,
                        createdAt: entry.createdAt,
                    })),
            },
            updatedAt: value.updatedAt,
        };
    });
    const response = {
        ...object,
        ...(isMarketer(viewer) && !object.previewGeneratedAt
            ? { clientPreviewToken: null }
            : {}),
        marketingRepresentative: marketer
            ? { _id: marketer._id, name: marketer.name }
            : null,
        panels: visiblePanels,
        panelIds: projectPanels.map((panel) => panel._id),
        panelCount: projectPanels.length,
        quotePreviewUrl:
            object.previewGeneratedAt && object.clientPreviewToken
                ? `${String(process.env.FRONTEND_URL || "").replace(/\/$/, "")}/p/${object.clientPreviewToken}`
                : "",
    };
    if (!isProductionRestrictedViewer(viewer)) return response;
    return {
        _id: response._id,
        projectCode: response.projectCode,
        status: response.status,
        client: { name: response.client?.name || "" },
        source: response.source,
        marketingRepresentative: response.marketingRepresentative,
        panels: response.panels,
        panelIds: response.panelIds,
        panelCount: response.panelCount,
        updatedAt: response.updatedAt,
    };
};
const nextProjectCode = async () => {
    const year = new Date().getFullYear();
    const sequence = await counters.next(`project-${year}`);
    if (!Number.isSafeInteger(sequence) || sequence < 1)
        throw new Error("تعذر إنشاء رقم مشروع متسلسل آمن.");
    // padStart sets a minimum width only; after 999999 the code grows to seven
    // digits automatically and never truncates or overwrites an older code.
    return `PRJ-${year}-${String(sequence).padStart(6, "0")}`;
};
const marketerPanelIsComplete = (panel) => {
    const data = panel.marketerData || {};
    if (
        !Array.isArray(data.thickness) ||
        !data.thickness.length ||
        !data.panelTypeKey ||
        typeof data.hasCopper !== "boolean"
    )
        return false;
    if (data.panelTypeKey === "control" && !data.controlInstallation)
        return false;
    if (data.hasCopper !== true) return true;
    const copper = data.copperDetails || {};
    const groups = Array.isArray(copper.branchGroups) ? copper.branchGroups : [];
    return Boolean(
        copper.switches &&
        copper.mainKey &&
        groups.length &&
        groups.every(
            (group) =>
                group.optionKey &&
                Number.isInteger(Number(group.count)) &&
                Number(group.count) > 0,
        ),
    );
};
const buildSimilarityReview = async (client) => {
    const enteredName = String(client?.name || "").trim();
    if (!enteredName || client?.id)
        return {
            enteredName,
            resolved: Boolean(client?.id),
            resolution: client?.id ? "existing" : "",
            candidates: [],
        };
    const existing = await clients.select_for_name_review();
    const candidates = existing
        .map((item) => ({ item, ...compareClientNames(enteredName, item.name) }))
        .filter((entry) => entry.isCandidate)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 5)
        .map(({ item, similarity }) => ({
            clientId: item._id,
            name: item.name,
            type: item.type,
            profitPercentage: item.profitPercentage,
            similarity,
        }));
    return {
        enteredName,
        resolved: candidates.length === 0,
        resolution: candidates.length ? "" : "new",
        candidates,
    };
};
const getProjects = async (req, res, next) => {
    try {
        const condition = { isDeleted: false };
        if (isMarketer(req.user)) condition.marketingId = req.user._id;
        else if (isProductionSupervisor(req.user)) condition.status = "inProgress";
        else if (!isOwner(req.user)) condition.status = { $ne: "draft" };
        let result = await projects.find(condition);
        if (isProductionRestrictedViewer(req.user)) {
            const executionPanels = await panels.find({
                isDeleted: false,
                status: { $in: productionStatusesFor(req.user) },
            });
            const ids = new Set(
                executionPanels.map((panel) => String(panel.projectId)),
            );
            result = result.filter((project) => ids.has(String(project._id)));
        }
        res.json(
            await Promise.all(
                result.map((project) => hydrate(project, false, req.user)),
            ),
        );
    } catch (error) {
        next(error);
    }
};
const getProject = async (req, res, next) => {
    try {
        const project = await projects
            .findOne({ _id: req.params.id, isDeleted: false })
            .select("+clientPreviewToken");
        if (!project)
            return res
                .status(404)
                .json({ status: "error", message: "المشروع غير موجود." });
        if (!canSeeProject(req.user, project))
            return res
                .status(403)
                .json({ status: "error", message: "لا تملك صلاحية عرض هذا المشروع." });
        if (isProductionSupervisor(req.user) && project.status !== "inProgress")
            return res
                .status(403)
                .json({
                    status: "error",
                    message: "مشرف المرحلة يمكنه عرض المشاريع قيد التنفيذ فقط.",
                });
        if (isProductionRestrictedViewer(req.user)) {
            const visiblePanel = await panels.findOne({
                projectId: project._id,
                isDeleted: false,
                status: { $in: productionStatusesFor(req.user) },
            });
            if (!visiblePanel)
                return res
                    .status(403)
                    .json({
                        status: "error",
                        message: "لا توجد لوحة في مرحلة الإنتاج المتاحة لهذا الحساب.",
                    });
        }
        res.json(await hydrate(project, false, req.user));
    } catch (error) {
        next(error);
    }
};
const createProject = async (req, res, next) => {
    try {
        if (!isMarketer(req.user))
            return res
                .status(403)
                .json({ status: "error", message: "إنشاء المشاريع متاح للمندوب فقط." });
        const client = {
            id: req.body?.client?.id || null,
            name: String(req.body?.client?.name || "").trim(),
            type: req.body?.client?.type || "",
            profitPercentage: req.body?.client?.profitPercentage ?? null,
        };
        if (!client.name)
            return res
                .status(400)
                .json({
                    status: "error",
                    message: "اكتب اسم العميل أو اختر عميلًا موجودًا.",
                });
        // The source is derived from the authenticated workflow, never from a
        // client-controlled request field. WhatsApp creates its own projects in
        // the webhook controller.
        const source = "marketing";
        const project = await projects.create({
            projectCode: await nextProjectCode(),
            marketingId: req.user._id,
            client,
            clientNameReview: await buildSimilarityReview(client),
            source,
            status: "draft",
        });
        res
            .status(201)
            .json({ status: "ok", project: await hydrate(project, false, req.user) });
    } catch (error) {
        next(error);
    }
};
const updateProject = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            _id: req.params.id,
            isDeleted: false,
        });
        if (!project)
            return res
                .status(404)
                .json({ status: "error", message: "المشروع غير موجود." });
        const marketerDraft =
            isMarketer(req.user) &&
            sameId(project.marketingId, req.user._id) &&
            project.status === "draft";
        const manualEngineer = isEngineer(req.user) && project.source === "manual";
        if (!marketerDraft && !isOwner(req.user) && !manualEngineer)
            return res
                .status(403)
                .json({ status: "error", message: "المشروع غير مفتوح للتعديل." });
        const update = {};
        // The marketer chooses the client once in the creation dialog. Shared
        // pricing data is completed through setup, while manual projects remain
        // editable by their engineer.
        if ((isOwner(req.user) || manualEngineer) && req.body.client)
            update.client = { ...project.client.toObject(), ...req.body.client };
        if ((isOwner(req.user) || manualEngineer) && req.body.prices)
            update.prices = { ...project.prices.toObject(), ...req.body.prices };
        const saved = await projects.update({ _id: project._id }, update);
        res.json({ status: "ok", project: await hydrate(saved, false, req.user) });
    } catch (error) {
        next(error);
    }
};
const acquireSetupLock = async (req, res, next) => {
    try {
        if (!isEngineer(req.user) && !isOwner(req.user))
            return res
                .status(403)
                .json({ status: "error", message: "إعداد المشروع متاح للمهندس فقط." });
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);
        const project = await projects.update(
            {
                _id: req.params.id,
                isDeleted: false,
                status: "created",
                $or: [
                    { "setupLock.userId": null },
                    { "setupLock.userId": req.user._id },
                    { "setupLock.expiresAt": { $lte: now } },
                ],
            },
            { setupLock: { userId: req.user._id, acquiredAt: now, expiresAt } },
        );
        if (!project)
            return res
                .status(409)
                .json({
                    status: "error",
                    message: "مهندس آخر يكمل بيانات المشروع حاليًا.",
                });
        res.json({
            status: "ok",
            project: await hydrate(project, false, req.user),
            expiresAt,
        });
    } catch (error) {
        next(error);
    }
};
const completeSetup = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            _id: req.params.id,
            isDeleted: false,
            status: "created",
        });
        if (!project)
            return res
                .status(409)
                .json({
                    status: "error",
                    message: "المشروع ليس في مرحلة استكمال البيانات.",
                });
        if (!isOwner(req.user) && !sameId(project.setupLock?.userId, req.user._id))
            return res
                .status(409)
                .json({ status: "error", message: "يجب حجز إعداد المشروع أولًا." });
        const client = { ...project.client.toObject(), ...req.body.client };
        const prices = { ...project.prices.toObject(), ...req.body.prices };
        const clientNameReview = {
            ...(project.clientNameReview || {}),
            ...(req.body.clientNameReview || {}),
        };
        if (
            !client.name ||
            !client.type ||
            !Number(client.profitPercentage) ||
            !Number(prices.sheetPrice) ||
            !Number(prices.paintPrice)
        )
            return res
                .status(400)
                .json({
                    status: "error",
                    message: "أكمل نوع العميل ونسبة الربح وسعر الصاج والدهان.",
                });
        if (client.id) {
            const existingClient = await clients.select_one({ _id: client.id });
            if (!existingClient)
                return res
                    .status(400)
                    .json({ status: "error", message: "سجل العميل المختار غير موجود." });
            client.name = existingClient.name;
            client.type = existingClient.type;
            client.profitPercentage = existingClient.profitPercentage;
            clientNameReview.resolved = true;
            clientNameReview.resolution = "existing";
        } else {
            if (
                (clientNameReview.candidates || []).length &&
                (!clientNameReview.resolved || clientNameReview.resolution !== "new")
            )
                return res
                    .status(409)
                    .json({
                        status: "error",
                        message:
                            "راجع الأسماء المتشابهة واختر سجلًا موجودًا أو أكد أنه عميل جديد.",
                    });
            const createdClient = await clients.add_one({
                name: client.name.trim(),
                type: client.type,
                profitPercentage: Number(client.profitPercentage),
            });
            client.id = createdClient._id;
            clientNameReview.resolved = true;
            clientNameReview.resolution = "new";
        }
        const saved = await projects.update(
            { _id: project._id },
            {
                client,
                clientNameReview,
                prices,
                status: "inProgress",
                setupLock: { userId: null, acquiredAt: null, expiresAt: null },
            },
        );
        res.json({ status: "ok", project: await hydrate(saved, false, req.user) });
    } catch (error) {
        next(error);
    }
};
const submitProject = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            _id: req.params.id,
            isDeleted: false,
            status: "draft",
        });
        if (
            !project ||
            (!isOwner(req.user) && !sameId(project.marketingId, req.user._id))
        )
            return res
                .status(403)
                .json({ status: "error", message: "لا يمكنك إرسال هذا المشروع." });
        const list = await panels.find({
            projectId: project._id,
            isDeleted: false,
        });
        if (!list.length)
            return res
                .status(400)
                .json({
                    status: "error",
                    message: "أضف لوحة واحفظها قبل إرسال المشروع.",
                });
        if (list.some((panel) => !panel.marketerSaved))
            return res
                .status(400)
                .json({
                    status: "error",
                    message: "افتح كل لوحة واضغط حفظ اللوحة قبل إرسال المشروع للمهندسين.",
                });
        if (list.some((panel) => !marketerPanelIsComplete(panel)))
            return res
                .status(400)
                .json({
                    status: "error",
                    message:
                        "توجد لوحة محفوظة ببيانات ناقصة. افتح كل لوحة وأكمل الحقول الإلزامية قبل الإرسال.",
                });
        await panels.updateMany(
            { projectId: project._id, isDeleted: false },
            {
                $set: { status: "pendingPricing" },
                $push: {
                    statusHistory: {
                        from: "draft",
                        to: "pendingPricing",
                        action: "projectSubmitted",
                        actorId: req.user._id,
                        actorName: req.user.name || "",
                        actorRole: req.user.role,
                    },
                },
            },
        );
        const saved = await projects.update(
            { _id: project._id },
            {
                status: "created",
                marketingEditSession: { active: false, openedBy: null, openedAt: null },
            },
        );
        await createInternalNotifications({
            roles: [...DRAWING_ENGINEER_ROLES, "OwnerManager"],
            excludeUserId: req.user._id,
            project: saved,
            type: "projectPendingPricing",
            title: "مشروع جديد في انتظار التسعير",
            body: `${saved.projectCode} — ${saved.client?.name || "عميل غير محدد"}`,
            actor: req.user,
        });
        const recipients = await users.selectall({
            role: { $in: [...DRAWING_ENGINEER_ROLES, "OwnerManager"] },
            approved: true,
            isDeleted: false,
            phoneNumber: { $nin: [null, ""] },
        });
        const notificationProject = {
            ...(saved.toObject?.() || saved),
            panels: list,
        };
        const notifications = await Promise.allSettled(
            recipients.map((recipient) =>
                sendNewProjectAssigned(
                    recipient.phoneNumber,
                    notificationProject,
                    req.user.name || "غير محدد",
                ),
            ),
        );
        const acceptedIds = notifications
            .filter((item) => item.status === "fulfilled")
            .map((item) => item.value?.messages?.[0]?.id)
            .filter(Boolean);
        if (acceptedIds.length)
            await new Promise((resolve) => setTimeout(resolve, 1800));
        const deliveryRows = await Promise.all(
            acceptedIds.map((id) => whatsappMessages.findByProviderMessageId(id)),
        );
        const failedDeliveryRows = deliveryRows.filter(
            (row) => row?.status === "failed",
        );

        const notificationFailed = failedDeliveryRows.length;

        const notified =
            notifications.filter((item) => item.status === "fulfilled").length -
            notificationFailed;

        const rejectedNotifications = notifications.filter(
            (item) => item.status === "rejected"
        );

        const notificationErrors = [
            ...failedDeliveryRows.map((row) => ({
                type: "MetaDeliveryError",
                message: whatsappFailureReason(row),
                code: row?.rawPayload?.errors?.[0]?.code || null,
                details:
                    row?.rawPayload?.errors?.[0]?.error_data?.details || null,
            })),

            ...rejectedNotifications.map((item) => ({
                type: "WhatsAppTemplateError",
                message:
                    item.reason?.metaDetails ||
                    item.reason?.message ||
                    "تعذر إرسال قالب WhatsApp.",
                code: item.reason?.metaCode || null,
                subcode: item.reason?.metaSubcode || null,
            })),
        ];

        const hasWhatsappError = notificationErrors.length > 0;

        const notificationMessage = !recipients.length
            ? "لا يوجد مهندس أو Owner Manager معتمد لديه رقم WhatsApp مسجل."
            : hasWhatsappError
                ? "تم حفظ المشروع، لكن تعذر إرسال إشعار WhatsApp."
                : notified < recipients.length
                    ? `وصل القالب إلى ${notified} من أصل ${recipients.length} مستلم.`
                    : `تم إرسال قالب المشروع إلى ${notified} مستلم.`;

        notifications.forEach((item) => {
            if (item.status === "rejected") {
                console.error("New project WhatsApp template failed:", {
                    reason: item.reason,
                    message: item.reason?.message,
                    metaCode: item.reason?.metaCode,
                    metaSubcode: item.reason?.metaSubcode,
                    metaDetails: item.reason?.metaDetails,
                });
            }
        });

        return res.status(200).json({
            status: "ok",
            message: "تم إرسال المشروع للمهندسين.",
            notified,
            notificationFailed,
            notificationMessage,
            notificationErrors,
            project: await hydrate(saved, false, req.user),
        });

        return res.status(200).json({
            status: "ok",
            message: "تم إرسال المشروع للمهندسين.",
            notified,
            notificationFailed,
            notificationMessage,

            // التفاصيل الحقيقية للمطور
            notificationErrors,

            project: await hydrate(saved, false, req.user)
        });
        notifications.forEach((item) => {
            if (item.status === "rejected")
                console.error(
                    "New project WhatsApp template failed:",
                    item.reason?.message || item.reason,
                );
        });
        res.json({
            status: "ok",
            message: "تم إرسال المشروع للمهندسين.",
            notified,
            notificationFailed,
            notificationMessage,
            notificationErrors,
            project: await hydrate(saved, false, req.user),
        });
    } catch (error) {
        next(error);
    }
};
const regeneratePreview = async (req, res, next) => {
    try {
        const project = await projects
            .findOne({ _id: req.params.id, isDeleted: false })
            .select("+clientPreviewToken");
        if (!project || (!isOwner(req.user) && !isEngineer(req.user)))
            return res
                .status(403)
                .json({
                    status: "error",
                    message: "لا تملك صلاحية استخراج عرض السعر.",
                });
        const list = await panels.find({
            projectId: project._id,
            isDeleted: false,
        });
        const allowed = [
            "quoteCompleted",
            "executionPdfRequested",
            "executionPdfReady",
            "executionConfirmed",
            "manufacturingFilesPending",
            "manufacturingFilesReady",
            "pendingLaserDownload",
            "laser",
            "manufacturing",
            "painting",
            "assembly",
            "completed",
        ];
        if (!list.length || list.some((panel) => !allowed.includes(panel.status)))
            return res
                .status(409)
                .json({
                    status: "error",
                    message: "يجب إتمام تسعير جميع اللوحات المطلوبة أولًا.",
                });
        const token =
            project.clientPreviewToken || crypto.randomBytes(32).toString("hex");
        const saved = await projects.update(
            { _id: project._id },
            {
                clientPreviewToken: token,
                previewVersion: Number(project.previewVersion || 0) + 1,
                previewGeneratedAt: new Date(),
                status: "inProgress",
            },
        );
        await createInternalNotifications({
            userIds: [project.marketingId],
            roles: ["MarketingManager", "OwnerManager"],
            excludeUserId: req.user._id,
            project: saved,
            type: "projectQuoteReady",
            title: "عرض سعر المشروع جاهز",
            body: `${saved.projectCode} — تم تسعير جميع اللوحات وإصدار رابط المعاينة`,
            actor: req.user,
        });
        const previewUrl = `${String(process.env.FRONTEND_URL || "").replace(/\/$/, "")}/p/${token}`;
        let notificationMessage = "";
        let notified = 0;
        if (["marketing", "whatsapp"].includes(project.source)) {
            const recipients = await users.selectall({
                role: { $in: ["Marketer", "OwnerManager"] },
                approved: true,
                isDeleted: false,
                phoneNumber: { $nin: [null, ""] },
            });
            const uniqueRecipients = [
                ...new Map(
                    recipients.map((recipient) => [String(recipient._id), recipient]),
                ).values(),
            ];
            if (!uniqueRecipients.length)
                notificationMessage =
                    "تم حفظ المشروع وإصدار العرض المجمع، لكن لا يوجد مسوّق أو Owner Manager لديه رقم WhatsApp مسجل.";
            else {
                const results = await Promise.allSettled(
                    uniqueRecipients.map((recipient) =>
                        sendProjectCompletedPreview(
                            recipient.phoneNumber,
                            { ...(saved.toObject?.() || saved), panels: list },
                            previewUrl,
                        ),
                    ),
                );
                notified = results.filter(
                    (result) => result.status === "fulfilled",
                ).length;
                const failed = results.find((result) => result.status === "rejected");
                if (failed)
                    notificationMessage = `تم حفظ المشروع وإصدار العرض المجمع، ووصل WhatsApp إلى ${notified} من أصل ${uniqueRecipients.length}. سبب أول فشل: ${failed.reason?.message || "خطأ غير معروف"}`;
            }
        }
        res.json({
            status: "ok",
            previewUrl,
            notified,
            notificationMessage,
            project: await hydrate(saved, false, req.user),
        });
    } catch (error) {
        next(error);
    }
};
const getPreview = async (req, res, next) => {
    try {
        const project = await projects
            .findOne({ clientPreviewToken: req.params.key, isDeleted: false })
            .select("+clientPreviewToken");
        if (!project)
            return res
                .status(404)
                .json({ status: "error", message: "رابط المعاينة غير صالح." });
        const hydrated = await hydrate(project);
        const configuration = await systemConfiguration.get();
        res.json({
            project: {
                ...hydrated,
                panels: hydrated.panels.map((panel) => {
                    const executionIsVisible =
                        ["ready", "confirmed"].includes(panel.executionPdf?.status) &&
                        !panel.executionPdf?.skipped;
                    return {
                        ...panel,
                        ...(panel.marketerData || {}),
                        ...(panel.pricing || {}),
                        panelId: panel._id,
                        executionPdf: executionIsVisible
                            ? {
                                ...(panel.executionPdf || {}),
                                files: (panel.executionPdf?.files || [])
                                    .filter((file) => file.purpose !== "generatedPdf")
                                    .map((file) => ({
                                        _id: file._id,
                                        fileName: file.fileName,
                                        mimeType: file.mimeType,
                                        fileSize: file.fileSize,
                                        purpose: file.purpose,
                                    })),
                            }
                            : {
                                status: panel.executionPdf?.status || "notRequested",
                                skipped: Boolean(panel.executionPdf?.skipped),
                            },
                    };
                }),
            },
            copperConfiguration: configuration?.copperConfiguration || {},
        });
    } catch (error) {
        next(error);
    }
};
const getPreviewExecutionPdfFile = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            clientPreviewToken: req.params.key,
            isDeleted: false,
        });
        if (!project)
            return res
                .status(404)
                .json({ status: "error", message: "رابط المعاينة غير صالح." });
        const panel = await panels.findOne({
            _id: req.params.panelId,
            projectId: project._id,
            isDeleted: false,
        });
        const executionIsVisible =
            panel &&
            [
                "executionPdfReady",
                "executionConfirmed",
                "manufacturingFilesPending",
                "manufacturingFilesReady",
                "pendingLaserDownload",
                "laser",
                "manufacturing",
                "painting",
                "assembly",
                "completed",
            ].includes(panel.status) &&
            !panel.executionPdf?.skipped;
        const file = executionIsVisible
            ? panel.executionPdf?.files?.id(req.params.fileId)
            : null;
        if (
            !file ||
            file.purpose === "generatedPdf" ||
            !String(file.mimeType || "").startsWith("image/")
        ) {
            return res
                .status(404)
                .json({ status: "error", message: "صورة PDF التنفيذ غير موجودة." });
        }
        const stored = await downloadStoredFile(file.storageFileId);
        res.setHeader(
            "Content-Type",
            file.mimeType || stored.mimeType || "application/octet-stream",
        );
        res.setHeader("Cache-Control", "private, max-age=300");
        res.send(stored.buffer);
    } catch (error) {
        next(error);
    }
};
const getPreviewExecutionPdfUrl = async (req, res, next) => {
    try {
        const project = await projects.findOne({ clientPreviewToken: req.params.key, isDeleted: false });
        if (!project) return res.status(404).json({ status: "error", message: "رابط المعاينة غير صالح." });
        const panel = await panels.findOne({ _id: req.params.panelId, projectId: project._id, isDeleted: false });
        const executionIsVisible = panel && [
            "executionPdfReady", "executionConfirmed", "manufacturingFilesPending",
            "manufacturingFilesReady", "pendingLaserDownload", "laser", "manufacturing",
            "painting", "assembly", "completed",
        ].includes(panel.status) && !panel.executionPdf?.skipped;
        const file = executionIsVisible ? panel.executionPdf?.files?.id(req.params.fileId) : null;
        if (!file || file.purpose === "generatedPdf" || !String(file.mimeType || "").startsWith("image/")) {
            return res.status(404).json({ status: "error", message: "صورة PDF التنفيذ غير موجودة." });
        }
        const url = await createDownloadUrl(file.storageFileId);
        res.json({ url, expiresIn: 600 });
    } catch (error) {
        next(error);
    }
};
const removeProject = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            _id: req.params.id,
            isDeleted: false,
        });
        const marketerCanDelete =
            project &&
            isMarketer(req.user) &&
            sameId(project.marketingId, req.user._id) &&
            project.status === "draft";
        if (!project || (!isOwner(req.user) && !marketerCanDelete))
            return res
                .status(403)
                .json({
                    status: "error",
                    message:
                        "لا يمكن حذف المشروع بعد إرساله؛ الحذف متاح للـOwner Manager.",
                });
        const now = new Date();
        await projects.update(
            { _id: project._id },
            { isDeleted: true, deletedAt: now, deletedBy: req.user._id },
        );
        await panels.updateMany(
            { projectId: project._id },
            { $set: { isDeleted: true, deletedAt: now, deletedBy: req.user._id } },
        );
        res.json({
            status: "ok",
            message: "تم نقل المشروع ولوحاته إلى سلة المحذوفات.",
        });
    } catch (error) {
        next(error);
    }
};

const getDeletedProjects = async (req, res, next) => {
    try {
        const condition = { isDeleted: true };
        if (!isOwner(req.user)) condition.deletedBy = req.user._id;
        const deleted = await projects.find(condition);
        res.json(
            await Promise.all(
                deleted.map((project) => hydrate(project, true, req.user)),
            ),
        );
    } catch (error) {
        next(error);
    }
};

const restoreProject = async (req, res, next) => {
    try {
        const condition = { _id: req.params.id, isDeleted: true };
        if (!isOwner(req.user)) condition.deletedBy = req.user._id;
        const project = await projects.update(condition, {
            isDeleted: false,
            deletedAt: null,
            deletedBy: null,
        });
        if (!project)
            return res
                .status(404)
                .json({ status: "error", message: "المشروع المحذوف غير موجود." });
        await panels.updateMany(
            { projectId: project._id },
            { $set: { isDeleted: false, deletedAt: null, deletedBy: null } },
        );
        res.json({
            status: "ok",
            project: await hydrate(project, false, req.user),
        });
    } catch (error) {
        next(error);
    }
};

const permanentlyDeleteProject = async (req, res, next) => {
    try {
        const condition = { _id: req.params.id, isDeleted: true };
        if (!isOwner(req.user)) condition.deletedBy = req.user._id;
        const project = await projects.findOne(condition);
        if (!project)
            return res
                .status(404)
                .json({ status: "error", message: "المشروع المحذوف غير موجود." });
        const projectPanels = await panels.find({ projectId: project._id });
        const whatsappMedia = await whatsappMessages.findByProject(project._id);
        const storageIds = new Set([
            ...projectPanels
                .flatMap((panel) => [
                ...(panel.attachments || []),
                ...(panel.executionPdf?.files || []),
                ...(panel.manufacturing?.files || []),
                ])
                .map((file) => file.storageFileId)
                .filter(Boolean),
            ...whatsappMedia
                .filter((message) => message.media?.storageProvider === "r2")
                .map((message) => message.media?.storageFileId)
                .filter(Boolean),
        ]);
        // Do not erase MongoDB references if R2 did not confirm the deletion.
        // This leaves the project recoverable for a safe retry instead of
        // creating an orphaned file that can no longer be reached by the UI.
        await Promise.all([...storageIds].map(deleteStoredFile));
        await Promise.all([
            panels.deleteMany({ projectId: project._id }),
            whatsappMessages.deleteByProject(project._id),
            notifications.model().deleteMany({ projectId: project._id }),
            projects.deleteOne({ _id: project._id }),
        ]);
        res.json({
            status: "ok",
            message: "تم حذف المشروع ولوحاته وملفاته نهائيًا.",
        });
    } catch (error) {
        next(error);
    }
};

const getProjectMedia = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            _id: req.params.id,
            isDeleted: false,
        });
        if (!project || !canSeeProject(req.user, project))
            return res
                .status(404)
                .json({ status: "error", message: "المشروع غير موجود." });
        if (
            isProductionRestrictedViewer(req.user) &&
            !canViewProductionReferences(req.user)
        )
            return res
                .status(403)
                .json({
                    status: "error",
                    message: "مرفقات المشروع غير متاحة لهذا الحساب.",
                });
        const allowedStatuses = isProductionRestrictedViewer(req.user)
            ? productionStatusesFor(req.user)
            : null;
        const requestedPanelId = String(req.query?.panelId || "").trim();
        const projectPanels = await panels.find({
            projectId: project._id,
            isDeleted: false,
            ...(requestedPanelId ? { _id: requestedPanelId } : {}),
            ...(allowedStatuses ? { status: { $in: allowedStatuses } } : {}),
        });
        const media = projectPanels.flatMap((panel) =>
            (panel.attachments || []).map((file) => ({ panel, file })),
        );
        // Return short-lived URLs with the list, rather than requiring the
        // browser to make one extra API request for every attachment.
        res.json(await Promise.all(media.map(async ({ panel, file }) => ({
            id: file._id,
            panelId: panel._id,
            type: String(file.mimeType || "").startsWith("audio/")
                ? "audio"
                : String(file.mimeType || "").startsWith("video/")
                    ? "video"
                    : "image",
            mimeType: file.mimeType,
            fileName: file.fileName,
            fileSize: file.fileSize,
            createdAt: file.uploadedAt,
            url: await createDownloadUrl(file.storageFileId),
            expiresIn: 600,
        }))));
    } catch (error) {
        next(error);
    }
};

const findMedia = async (projectId, mediaId, viewer = null) => {
    const allowedStatuses = isProductionRestrictedViewer(viewer)
        ? productionStatusesFor(viewer)
        : null;
    const projectPanels = await panels.find({
        projectId,
        isDeleted: false,
        ...(allowedStatuses ? { status: { $in: allowedStatuses } } : {}),
    });
    for (const panel of projectPanels) {
        const file = panel.attachments?.id(mediaId);
        if (file) return { panel, file };
    }
    return null;
};
const getProjectMediaFile = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            _id: req.params.id,
            isDeleted: false,
        });
        if (!project || !canSeeProject(req.user, project))
            return res.sendStatus(404);
        if (
            isProductionRestrictedViewer(req.user) &&
            !canViewProductionReferences(req.user)
        )
            return res.sendStatus(403);
        const media = await findMedia(project._id, req.params.mediaId, req.user);
        if (!media) return res.sendStatus(404);
        const stored = await downloadStoredFile(media.file.storageFileId);
        res.setHeader("Content-Type", media.file.mimeType || stored.mimeType);
        res.setHeader("Cache-Control", "private, max-age=300");
        res.send(stored.buffer);
    } catch (error) {
        next(error);
    }
};
const canEditProjectMedia = (project, panel, user) => {
    const ownsPanelEditSession =
        panel.marketingEditSession?.active &&
        sameId(panel.marketingEditSession?.openedBy, user._id);
    return (isOwner(user) && (panel.status === "draft" || ownsPanelEditSession)) ||
        (isMarketer(user) &&
            sameId(project.marketingId, user._id) &&
            (panel.status === "draft" || ownsPanelEditSession));
};
const loadProjectMediaUploadTarget = async (req) => {
    const project = await projects.findOne({ _id: req.params.id, isDeleted: false });
    const panel = await panels.findOne({
        _id: req.body?.panelId,
        projectId: req.params.id,
        isDeleted: false,
    });
    if (!project || !panel) return { error: { status: 400, message: "اختر لوحة صحيحة لإضافة المرفقات." } };
    if (!canEditProjectMedia(project, panel, req.user)) {
        return { error: { status: 403, message: "إضافة المرفقات غير متاحة في حالة اللوحة الحالية." } };
    }
    return { project, panel };
};
const validateProjectMediaUpload = (body = {}) => {
    const fileName = String(body.fileName || "").trim();
    const mimeType = String(body.mimeType || "").trim().toLowerCase();
    const fileSize = Number(body.fileSize);
    if (!fileName || !isDeclaredMediaAllowed({ fileName, mimeType })) {
        return { error: { status: 400, message: "اختر صورة أو فيديو أو تسجيلًا صوتيًا أولًا." } };
    }
    if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_SINGLE_PART_UPLOAD_BYTES) {
        return { error: { status: 413, message: "حجم المرفق غير صالح أو أكبر من الحد المسموح." } };
    }
    return { fileName, mimeType, fileSize };
};
const signProjectMediaUpload = async (req, res, next) => {
    try {
        const target = await loadProjectMediaUploadTarget(req);
        if (target.error) return res.status(target.error.status).json({ status: "error", message: target.error.message });
        const details = validateProjectMediaUpload(req.body);
        if (details.error) return res.status(details.error.status).json({ status: "error", message: details.error.message });
        const storageFileId = createObjectKey({
            prefix: `projects/${target.project._id}/panels/${target.panel._id}/attachments`,
            fileName: details.fileName,
        });
        const signed = await createUploadUrl({ key: storageFileId, mimeType: details.mimeType });
        const tokenKey = process.env.TOKEN_KEY || process.env.JWT_SECRET || process.env.SECRET_KEY;
        if (!tokenKey) throw new Error("JWT secret is not configured.");
        const uploadToken = jwt.sign({
            purpose: "r2-project-media-upload",
            projectId: String(target.project._id),
            panelId: String(target.panel._id),
            storageFileId,
            fileName: details.fileName,
            mimeType: details.mimeType,
            fileSize: details.fileSize,
        }, tokenKey, { expiresIn: "15m" });
        return res.status(201).json({ ...signed, uploadToken });
    } catch (error) {
        next(error);
    }
};
const completeProjectMediaUpload = async (req, res, next) => {
    try {
        const target = await loadProjectMediaUploadTarget(req);
        if (target.error) return res.status(target.error.status).json({ status: "error", message: target.error.message });
        const tokenKey = process.env.TOKEN_KEY || process.env.JWT_SECRET || process.env.SECRET_KEY;
        let upload;
        try {
            upload = jwt.verify(String(req.body?.uploadToken || ""), tokenKey);
        } catch {
            return res.status(400).json({ status: "error", message: "رابط رفع المرفق انتهت صلاحيته. أعد المحاولة." });
        }
        if (upload.purpose !== "r2-project-media-upload" || upload.projectId !== String(target.project._id) || upload.panelId !== String(target.panel._id)) {
            return res.status(403).json({ status: "error", message: "بيانات رفع المرفق غير صالحة." });
        }
        const stored = await getVerifiedStoredFile(upload.storageFileId);
        if (!stored.size || stored.size > MAX_SINGLE_PART_UPLOAD_BYTES || (upload.fileSize && stored.size !== Number(upload.fileSize))) {
            return res.status(400).json({ status: "error", message: "تعذر التحقق من المرفق المرفوع." });
        }
        const header = await readStoredFileHeader(upload.storageFileId);
        if (!hasMatchingMediaSignature({ fileName: upload.fileName, header })) {
            await deleteStoredFile(upload.storageFileId);
            return res.status(400).json({ status: "error", message: "نوع المرفق لا يطابق محتواه الفعلي." });
        }
        const saved = await panels.update(
            { _id: target.panel._id },
            {
                $push: {
                    attachments: {
                        storageFileId: upload.storageFileId,
                        fileName: upload.fileName,
                        mimeType: upload.mimeType,
                        fileSize: Number(stored.size),
                        uploadedAt: new Date(),
                        uploadedBy: req.user._id,
                    },
                },
            },
        );
        const file = saved.attachments[saved.attachments.length - 1];
        res
            .status(201)
            .json({
                id: file._id,
                panelId: target.panel._id,
                type: upload.mimeType.startsWith("audio/")
                    ? "audio"
                    : upload.mimeType.startsWith("video/")
                        ? "video"
                        : "image",
                fileName: file.fileName,
                mimeType: file.mimeType,
                fileSize: file.fileSize,
            });
    } catch (error) {
        next(error);
    }
};
const getProjectMediaUrl = async (req, res, next) => {
    try {
        const project = await projects.findOne({ _id: req.params.id, isDeleted: false });
        if (!project || !canSeeProject(req.user, project)) return res.sendStatus(404);
        if (isProductionRestrictedViewer(req.user) && !canViewProductionReferences(req.user)) return res.sendStatus(403);
        const media = await findMedia(project._id, req.params.mediaId, req.user);
        if (!media) return res.sendStatus(404);
        const url = await createDownloadUrl(media.file.storageFileId);
        res.json({ url, expiresIn: 600 });
    } catch (error) {
        next(error);
    }
};
const deleteProjectMedia = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            _id: req.params.id,
            isDeleted: false,
        });
        const media = project && (await findMedia(project._id, req.params.mediaId));
        if (!project || !media)
            return res
                .status(404)
                .json({ status: "error", message: "المرفق غير موجود." });
        const ownsPanelEditSession =
            media.panel.marketingEditSession?.active &&
            sameId(media.panel.marketingEditSession?.openedBy, req.user._id);
        const canEdit =
            (isOwner(req.user) &&
                (media.panel.status === "draft" || ownsPanelEditSession)) ||
            (isMarketer(req.user) &&
                sameId(project.marketingId, req.user._id) &&
                (media.panel.status === "draft" || ownsPanelEditSession));
        if (!canEdit)
            return res
                .status(403)
                .json({ status: "error", message: "لا يمكنك حذف هذا المرفق الآن." });
        await deleteStoredFile(media.file.storageFileId);
        await panels.update(
            { _id: media.panel._id },
            { $pull: { attachments: { _id: media.file._id } } },
        );
        res.json({ status: "ok" });
    } catch (error) {
        next(error);
    }
};
const getProjectMediaWhatsappLink = async (req, res, next) => {
    try {
        const project = await projects.findOne({
            _id: req.params.id,
            isDeleted: false,
        });
        const panel = await panels.findOne({
            _id: req.query.panelId,
            projectId: req.params.id,
            isDeleted: false,
        });
        if (
            !project ||
            !panel ||
            !isMarketer(req.user) ||
            !sameId(project.marketingId, req.user._id)
        )
            return res
                .status(404)
                .json({ status: "error", message: "المشروع أو اللوحة غير موجودين." });
        const businessPhone = String(
            process.env.WHATSAPP_BUSINESS_NUMBER || "",
        ).replace(/\D/g, "");
        if (!businessPhone)
            return res
                .status(503)
                .json({
                    status: "error",
                    message: "رقم WhatsApp الخاص بالشركة غير مضبوط بعد.",
                });
        const text = `STARCO MEDIA #${project.projectCode} PANEL ${panel.sequence}`;
        res.json({
            status: "ok",
            text,
            url: `https://wa.me/${businessPhone}?text=${encodeURIComponent(text)}`,
        });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getProjects,
    getProject,
    createProject,
    updateProject,
    acquireSetupLock,
    completeSetup,
    submitProject,
    regeneratePreview,
    getPreview,
    getPreviewExecutionPdfFile,
    getPreviewExecutionPdfUrl,
    removeProject,
    getDeletedProjects,
    restoreProject,
    permanentlyDeleteProject,
    getProjectMedia,
    getProjectMediaFile,
    signProjectMediaUpload,
    completeProjectMediaUpload,
    getProjectMediaUrl,
    deleteProjectMedia,
    getProjectMediaWhatsappLink,
};

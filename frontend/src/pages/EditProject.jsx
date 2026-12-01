import { lazy, Suspense, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useNavigate, useParams } from "react-router-dom";
import {
  HiOutlineArrowLeft,
  HiOutlineLockClosed,
  HiOutlineUser,
} from "react-icons/hi";
import DashboardLayout from "../components/layout/DashboardLayout";
import PanelsTabs from "../components/projects/projectEditor/PanelsTabs";
import PanelEditor from "../components/projects/projectEditor/PanelEditor";
import SaveActions from "../components/projects/projectEditor/SaveActions";
import { ProjectProvider, useProject } from "../context/ProjectContext";
import WhatsappProjectData from "../components/projects/projectEditor/WhatsappProjectData";
import MarketingProjectEditor from "../components/projects/projectEditor/MarketingProjectEditor";
import { useAuth } from "../context/AuthContext";
import { claimPanel, getProject } from "../services/projectsAPI";
import { getPanelNameDirection } from "../utils/panelNameDirection";
import { useNotifications } from "../context/NotificationContext";
import PanelEditAction from "../components/projects/PanelEditAction";
import PanelEditSummary from "../components/projects/PanelEditSummary";
import { panelMarketingEditableStatuses } from "../utils/panelEditing";
import { showApiErrorToast } from "../utils/errorToast";
import {
  isDrawingEngineerRole,
  isProductionSupervisorRole,
  PRODUCTION_EXECUTION_REFERENCE_ROLES,
} from "../utils/roles";
import "../styles/ProjectEditor.css";

const ExecutionPdfWorkspace = lazy(
  () => import("../components/projects/projectEditor/ExecutionPdfWorkspace"),
);

function ExecutionWorkspace() {
  return (
    <Suspense
      fallback={<div className="route-loading">جاري تحميل مساحة PDF التنفيذ...</div>}
    >
      <ExecutionPdfWorkspace />
    </Suspense>
  );
}

const FULL_ENGINEER_PRODUCTION_ENTRY_STATUSES = new Set([
  "manufacturingFilesReady",
  "pendingLaserDownload",
  "laser",
  "manufacturing",
  "painting",
  "assembly",
  "completed",
]);

function QuoteEditor({
  readOnly = false,
  readOnlyMessage = "",
  allowPanelEditing = false,
}) {
  const { project, activePanel } = useProject();
  const [openedPanel, setOpenedPanel] = useState(activePanel);
  const panel = project?.panels?.[activePanel];
  const activePanelReadOnly =
    readOnly ||
    !["draft", "inProgress", "editing"].includes(panel?.quoteStatus);
  const canStartPanelEditing =
    panelMarketingEditableStatuses.has(panel?.status) &&
    (allowPanelEditing || !readOnly);
  return (
    <>
      {readOnlyMessage && (
        <div className="project-read-only-notice" dir="rtl">
          {readOnlyMessage}
        </div>
      )}
      <PanelsTabs
        readOnly={readOnly}
        openedPanel={openedPanel}
        onOpenPanel={(index) =>
          setOpenedPanel((current) => (current === index ? null : index))
        }
      />
      {openedPanel !== null && (
        <div className="project-read-only-fieldset panel-detail-shell">
          <div className="panel-detail-heading">
            <h2>
              <bdi dir={getPanelNameDirection(panel?.panelName)}>
                {panel?.panelName || `لوحة ${activePanel + 1}`}
              </bdi>
            </h2>
            <div className="panel-detail-heading-actions">
              {canStartPanelEditing && <StartEditingButton />}
              <PanelBackButton onClose={() => setOpenedPanel(null)} />
            </div>
          </div>
          <PanelEditSummary panel={panel} />
          {activePanelReadOnly && !readOnly && (
            <div className="project-read-only-notice">
              هذه اللوحة للعرض فقط؛ التعديل مفتوح للوحة المحددة وحدها.
            </div>
          )}
          <PanelEditor readOnly={activePanelReadOnly} />
        </div>
      )}
      <div className="project-read-only-fieldset">
        <fieldset className="project-read-only-fieldset" disabled={readOnly}>
          <SaveActions />
        </fieldset>
      </div>
    </>
  );
}

function StartEditingButton() {
  const { beginEditing, project, activePanel } = useProject();
  const panel = project?.panels?.[activePanel];
  return (
    <PanelEditAction
      panel={panel}
      onStart={(options) => beginEditing(panel?._id || panel?.panelId, options)}
      className="panel-inline-edit-btn"
    />
  );
}

function PanelBackButton({ onClose }) {
  const { panelId } = useParams();
  const navigate = useNavigate();
  const { project } = useProject();

  const handleBack = () => {
    if (panelId) {
      navigate(project?._id ? `/projects/${project._id}` : "/projects");
      return;
    }
    onClose?.();
  };

  return (
    <button type="button" onClick={handleBack}>
      العودة إلى اللوحات
    </button>
  );
}

const formatExactDate = (value) =>
  value
    ? new Intl.DateTimeFormat("ar-EG", {
        dateStyle: "full",
        timeStyle: "medium",
      }).format(new Date(value))
    : "غير محدد";

function ProjectAuditSummary({ showMarketer = false, showEngineer = false }) {
  const { project, activePanel } = useProject();
  const panel = project?.panels?.[activePanel];
  return (
    <section className="project-audit-summary" dir="rtl">
      {showMarketer && (
        <div>
          <span>المندوب المسؤول</span>
          <strong>
            {project?.marketingRepresentative?.name || "غير محدد"}
          </strong>
        </div>
      )}
      {showEngineer && (
        <div>
          <span>المهندس المسؤول عن عرض السعر</span>
          <strong>{panel?.assignedEngineer?.name || "غير محدد"}</strong>
        </div>
      )}
      <div>
        <span>تاريخ إنشاء المشروع</span>
        <strong>{formatExactDate(project?.createdAt)}</strong>
      </div>
      <div>
        <span>آخر تحديث</span>
        <strong>{formatExactDate(project?.updatedAt)}</strong>
      </div>
    </section>
  );
}

function ProjectPreviewLink() {
  const { project } = useProject();
  const includesExecutionPdf = (project?.panels || []).some((panel) =>
    ["ready", "confirmed"].includes(panel.executionPdf?.status),
  );
  const link = project?.clientPreviewToken
    ? `${window.location.origin}/p/${project.clientPreviewToken}`
    : "";
  if (!link) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      return toast.error("تعذر نسخ الرابط.");
    }
  };
  return (
    <section className="project-preview-link-card" dir="rtl">
      <div>
        <span>
          {includesExecutionPdf
            ? "رابط معاينة عرض السعر وPDF التنفيذ"
            : "رابط معاينة عرض السعر"}
        </span>
        <a href={link} target="_blank" rel="noreferrer">
          {link}
        </a>
      </div>
      <button type="button" onClick={copy}>
        نسخ الرابط
      </button>
    </section>
  );
}

function CompletedMarketingProject({ message, showExecution }) {
  const { project, activePanel } = useProject();
  const [openedPanel, setOpenedPanel] = useState(activePanel);
  const panel = project?.panels?.[activePanel];
  useEffect(() => {
    setOpenedPanel(activePanel);
  }, [activePanel]);
  return (
    <>
      {message && (
        <div className="project-read-only-notice" dir="rtl">
          {message}
        </div>
      )}
      <ProjectAuditSummary />
      <ProjectPreviewLink />
      {showExecution && <ExecutionWorkspace />}
      <PanelsTabs
        readOnly
        openedPanel={openedPanel}
        onOpenPanel={(index) =>
          setOpenedPanel((current) => (current === index ? null : index))
        }
      />
      {openedPanel !== null && (
        <div className="panel-detail-shell">
          <div className="panel-detail-heading">
            <h2>
              <bdi dir={getPanelNameDirection(panel?.panelName)}>
                {panel?.panelName || `لوحة ${activePanel + 1}`}
              </bdi>
            </h2>
            <div className="panel-detail-heading-actions">
              {panelMarketingEditableStatuses.has(panel?.status) && (
                <StartEditingButton />
              )}
              <PanelBackButton onClose={() => setOpenedPanel(null)} />
            </div>
          </div>
          <PanelEditSummary panel={panel} />
          <WhatsappProjectData />
        </div>
      )}
    </>
  );
}

function ProjectWorkspace({ readOnly, isMarketer }) {
  const { user } = useAuth();
  const { project } = useProject();
  const [tab, setTab] = useState("project-data");
  const activePanel =
    project?.panels?.find(
      (panel) =>
        String(panel._id || panel.panelId) ===
        String(window.location.pathname.split("/").pop()),
    ) || project?.panels?.[0];
  const isWhatsappProject = ["whatsapp", "marketing"].includes(project?.source);
  const isCompleted = project?.status === "completed";
  const quoteHasBeenPublished = Boolean(project?.previewGeneratedAt);
  const isQuoteCompleted =
    activePanel?.status === "quoteCompleted" && quoteHasBeenPublished;
  const hasPanelExecution = (project?.panels || []).some(
    (panel) =>
      (panel.executionPdf?.status &&
        panel.executionPdf.status !== "notRequested") ||
      (panel.manufacturing?.status &&
        panel.manufacturing.status !== "notStarted"),
  );
  const hasEditableQuotePanels = (project?.panels || []).some((panel) =>
    ["draft", "pending", "inProgress", "editing"].includes(panel.quoteStatus),
  );
  const isExecutionPhase =
    [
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
    ].includes(activePanel?.status) || hasPanelExecution;
  const marketingPanelEditing = Boolean(
    activePanel?.marketingEditSession?.active &&
    ["Marketer", "OwnerManager"].includes(user?.role),
  );
  const marketerCanEdit = project?.status === "draft" || marketingPanelEditing;
  const technicalCanEdit = ["pricing", "editing"].includes(activePanel?.status);
  const currentUserId = user?._id || user?.id;
  const assignedEngineerId =
    activePanel?.engineerId?._id ||
    activePanel?.engineerId ||
    activePanel?.assignedEngineer?._id ||
    activePanel?.assignedEngineer?.id;
  const assignedEngineerName =
    activePanel?.assignedEngineer?.name ||
    project?.workingEngineerName ||
    project?.assignedEngineer?.name ||
    "مهندس آخر";
  const claimedByAnotherEngineer =
    isDrawingEngineerRole(user?.role) &&
    Boolean(assignedEngineerId) &&
    String(assignedEngineerId) !== String(currentUserId || "");
  const editorReadOnly =
    readOnly || claimedByAnotherEngineer || !technicalCanEdit;
  const readOnlyMessage = claimedByAnotherEngineer
    ? `المهندس المسؤول عن رسم وتسعير هذه اللوحة هو ${assignedEngineerName}، لذلك تظهر لك بياناتها الهندسية للمعاينة فقط.`
    : !readOnly && isCompleted
      ? "هذا المشروع مكتمل نهائيًا وهو متاح للعرض فقط."
      : readOnly && user?.role !== "MarketingManager"
        ? "هذا المشروع للعرض فقط. التعديل والتسعير متاحان للمهندس وOwner Manager فقط."
        : "";
  const isProductionSupervisor = isProductionSupervisorRole(user?.role);
  const isDedicatedProductionRole = [
    "ProductionManager",
    "ProductionEngineer",
  ].includes(user?.role);
  const canViewProductionReferences =
    PRODUCTION_EXECUTION_REFERENCE_ROLES.includes(user?.role);
  const canViewQuoteReference =
    isDrawingEngineerRole(user?.role) || user?.role === "OwnerManager";

  if (marketingPanelEditing) return <MarketingProjectEditor />;
  if (isMarketer) {
    if (marketerCanEdit) return <MarketingProjectEditor />;
    const message = isQuoteCompleted
      ? ""
      : (activePanel?.status === "quoteCompleted" ||
            activePanel?.quotePublicationPending) &&
          !quoteHasBeenPublished
        ? "اكتمل تسعير هذه اللوحة داخليًا، وسيظهر عرض السعر بعد اعتماد المشروع وإرساله من المهندس."
        : isExecutionPhase
          ? ""
          : isCompleted
            ? "هذا المشروع مكتمل نهائيًا."
            : "هذا المشروع أُرسل للمهندس أو يعمل عليه حاليًا، لذلك بياناته للعرض فقط.";
    return (
      <CompletedMarketingProject
        message={message}
        showExecution={isQuoteCompleted || isExecutionPhase || isCompleted}
      />
    );
  }
  if (isQuoteCompleted) {
    if (isDedicatedProductionRole || user?.role === "MarketingManager")
      return (
        <>
          {isDedicatedProductionRole && (
            <div className="project-read-only-notice" dir="rtl">
              لا يمكنك التعديل على هذا المشروع لأنه لم يصل إلى مرحلة التنفيذ
              بعد. بيانات طلب المندوب متاحة للعرض فقط.
            </div>
          )}
          <ProjectAuditSummary
            showEngineer={isDedicatedProductionRole}
            showMarketer={user.role === "MarketingManager"}
          />
          {user.role === "MarketingManager" && <ProjectPreviewLink />}
          <PanelEditSummary panel={activePanel} />
          {user.role === "MarketingManager" && <ExecutionWorkspace />}
          <PanelsTabs readOnly />
          <WhatsappProjectData />
        </>
      );
    return (
      <>
        {claimedByAnotherEngineer && project?.source !== "manual" && (
          <div className="project-read-only-notice" dir="rtl">
            المهندس المسؤول عن رسم وتسعير هذه اللوحة هو {assignedEngineerName}،
            لذلك تظهر لك بياناتها الهندسية للمعاينة فقط.
          </div>
        )}
        <ProjectAuditSummary
          showMarketer={user?.role === "OwnerManager"}
          showEngineer={user?.role === "OwnerManager"}
        />
        <ProjectPreviewLink />
        <PanelEditSummary panel={activePanel} />
        {(user?.role === "OwnerManager" ||
          (isDrawingEngineerRole(user?.role) &&
            project?.source === "manual")) && <ExecutionWorkspace />}
        <div className="whatsapp-project-tabs" dir="rtl">
          <button
            className={tab === "project-data" ? "active" : ""}
            onClick={() => setTab("project-data")}
          >
            بيانات المشروع
          </button>
          <button
            className={tab === "quote" ? "active" : ""}
            onClick={() => setTab("quote")}
          >
            عرض السعر
          </button>
        </div>
        {tab === "project-data" ? (
          <>
            <PanelsTabs readOnly />
            <WhatsappProjectData />
          </>
        ) : (
          <QuoteEditor
            readOnly
            readOnlyMessage={
              claimedByAnotherEngineer
                ? "المشروع للمعاينة فقط لأنه محجوز لمهندس آخر."
                : readOnlyMessage
            }
            allowPanelEditing={!claimedByAnotherEngineer}
          />
        )}
      </>
    );
  }
  if ((isExecutionPhase || isCompleted) && !hasEditableQuotePanels)
    return (
      <>
        {!canViewProductionReferences && <ProjectPreviewLink />}
        <ExecutionWorkspace />
        <PanelEditSummary panel={activePanel} />
        {canViewProductionReferences ? (
          <details
            className="quote-reference-details production-project-reference"
            open
          >
            <summary>بيانات المشروع والمندوب</summary>
            <section className="project-audit-summary" dir="rtl">
              <div>
                <span>المندوب المسؤول</span>
                <strong>
                  {project?.marketingRepresentative?.name || "غير محدد"}
                </strong>
              </div>
            </section>
            <PanelsTabs readOnly />
            <WhatsappProjectData />
          </details>
        ) : (
          !isProductionSupervisor && (
            <details className="quote-reference-details">
              <summary>
                {isWhatsappProject
                  ? canViewQuoteReference
                    ? "عرض بيانات المشروع وعرض السعر"
                    : "عرض بيانات المشروع والمندوب"
                  : "عرض بيانات التسعير المحفوظة"}
              </summary>
              {isWhatsappProject ? (
                canViewQuoteReference ? (
                  <>
                    <div
                      className="whatsapp-project-tabs quote-reference-tabs"
                      dir="rtl"
                    >
                      <button
                        className={tab === "project-data" ? "active" : ""}
                        onClick={() => setTab("project-data")}
                      >
                        بيانات المشروع
                      </button>
                      <button
                        className={tab === "quote" ? "active" : ""}
                        onClick={() => setTab("quote")}
                      >
                        عرض السعر
                      </button>
                    </div>
                    {tab === "project-data" ? (
                      <>
                        <PanelsTabs readOnly />
                        <WhatsappProjectData />
                      </>
                    ) : (
                      <QuoteEditor readOnly readOnlyMessage={readOnlyMessage} />
                    )}
                  </>
                ) : (
                  <>
                    <PanelsTabs readOnly />
                    <WhatsappProjectData />
                  </>
                )
              ) : (
                <QuoteEditor readOnly readOnlyMessage={readOnlyMessage} />
              )}
            </details>
          )
        )}
      </>
    );
  if (!isWhatsappProject)
    return (
      <>
        {isExecutionPhase && <ExecutionWorkspace />}
        <QuoteEditor
          readOnly={editorReadOnly}
          readOnlyMessage={readOnlyMessage}
        />
      </>
    );
  return (
    <>
      {claimedByAnotherEngineer && !isExecutionPhase && (
        <div className="project-read-only-notice" dir="rtl">
          المهندس المسؤول عن رسم وتسعير هذه اللوحة هو {assignedEngineerName}،
          لذلك تظهر لك بياناتها الهندسية للمعاينة فقط.
        </div>
      )}
      {isExecutionPhase && <ExecutionWorkspace />}
      <div className="whatsapp-project-tabs" dir="rtl">
        <button
          className={tab === "project-data" ? "active" : ""}
          onClick={() => setTab("project-data")}
        >
          بيانات المشروع
        </button>
        <button
          className={tab === "quote" ? "active" : ""}
          onClick={() => setTab("quote")}
        >
          عرض السعر
        </button>
      </div>
      {tab === "project-data" ? (
        <>
          <PanelsTabs readOnly />
          <WhatsappProjectData />
        </>
      ) : (
        <QuoteEditor
          readOnly={editorReadOnly}
          readOnlyMessage={
            readOnly || claimedByAnotherEngineer
              ? claimedByAnotherEngineer
                ? "المشروع للمعاينة فقط لأنه محجوز لمهندس آخر."
                : readOnlyMessage
              : ""
          }
        />
      )}
    </>
  );
}

function EditProject() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { notifications, readProject } = useNotifications();
  const hasUnreadProjectNotification = notifications.some(
    (item) => !item.readAt && String(item.projectId) === String(id),
  );
  useEffect(() => {
    if (id && hasUnreadProjectNotification) readProject(id);
  }, [hasUnreadProjectNotification, id, readProject]);
  const latestWorkflowNotification = notifications.find(
    (item) => String(item.projectId) === String(id),
  );
  const latestWorkflowNotificationId = latestWorkflowNotification?._id;
  useEffect(() => {
    if (!latestWorkflowNotificationId) return;
    window.dispatchEvent(
      new CustomEvent("project:refresh", { detail: { projectId: id } }),
    );
  }, [id, latestWorkflowNotificationId]);
  useEffect(() => {
    if (!isDrawingEngineerRole(user?.role)) return;
    const stopNotification = notifications.find(
      (item) =>
        !item.readAt &&
        item.type === "panelMarketingEditStarted" &&
        String(item.projectId) === String(id),
    );
    if (!stopNotification) return;
    toast.error(
      stopNotification.title || "توقف عن العمل؛ المندوب يعدّل اللوحة الآن.",
      { duration: 7000 },
    );
    navigate("/projects", { replace: true });
  }, [id, navigate, notifications, user?.role]);
  const isMarketer = user?.role === "Marketer";
  const readOnly = !(
    user?.role === "OwnerManager" ||
    user?.role === "Marketer" ||
    isDrawingEngineerRole(user?.role)
  );

  return (
    <ProjectProvider projectId={id} readOnly={readOnly}>
      <DashboardLayout notAllowed={false}>
        <div className="project-editor-page">
          <PanelRouteGate readOnly={readOnly} isMarketer={isMarketer} />
        </div>
      </DashboardLayout>
    </ProjectProvider>
  );
}

function PanelRouteGate({ readOnly, isMarketer }) {
  const { panelId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { project, setProject, activePanel, setActivePanel } = useProject();
  const [locking, setLocking] = useState(false);

  useEffect(() => {
    const index = (project?.panels || []).findIndex(
      (panel) => String(panel._id || panel.panelId) === String(panelId),
    );
    if (index >= 0 && index !== activePanel) setActivePanel(index);
  }, [activePanel, panelId, project?.panels, setActivePanel]);

  useEffect(() => {
    if (
      project?.status === "created" &&
      (isDrawingEngineerRole(user?.role) || user?.role === "OwnerManager")
    )
      navigate(`/projects/${project._id}`, { replace: true });
  }, [navigate, project?._id, project?.status, user?.role]);

  const panel = project?.panels?.[activePanel];
  const currentUserId = user?._id || user?.id;
  const assignedEngineerId =
    panel?.engineerId?._id ||
    panel?.engineerId ||
    panel?.assignedEngineer?._id ||
    panel?.assignedEngineer?.id;
  const assignedToAnotherDrawingEngineer =
    isDrawingEngineerRole(user?.role) &&
    Boolean(assignedEngineerId) &&
    String(assignedEngineerId) !== String(currentUserId || "");
  const canEnterAsProductionEngineer =
    user?.role === "FullEngineer" &&
    FULL_ENGINEER_PRODUCTION_ENTRY_STATUSES.has(panel?.status);
  const blockForAnotherEngineer =
    assignedToAnotherDrawingEngineer && !canEnterAsProductionEngineer;
  useEffect(() => {
    if (!isDrawingEngineerRole(user?.role) || !panel?._id) return undefined;
    let active = true;
    const checkForMarketingEdit = async () => {
      try {
        const { data } = await getProject(project._id);
        if (!active) return;
        const remotePanel = (data?.panels || []).find(
          (item) =>
            String(item._id || item.panelId) ===
            String(panel._id || panel.panelId),
        );
        if (remotePanel?.marketingEditSession?.active) {
          toast.error(
            "المندوب طلب تعديل هذه اللوحة. تم إيقاف العمل وإعادتك إلى المشاريع.",
            { duration: 7000 },
          );
          navigate("/projects", { replace: true });
        }
      } catch {
        // The regular notification refresh remains the fallback.
      }
    };
    checkForMarketingEdit();
    const interval = window.setInterval(checkForMarketingEdit, 1500);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [navigate, panel?._id, panel?.panelId, project?._id, user?.role]);
  useEffect(() => {
    if (
      isDrawingEngineerRole(user?.role) &&
      panel?.marketingEditSession?.active
    ) {
      toast.error(
        "المندوب يعدّل هذه اللوحة حاليًا. تم إيقاف العمل عليها مؤقتًا.",
        { duration: 7000 },
      );
      navigate("/projects", { replace: true });
    }
  }, [navigate, panel?.marketingEditSession?.active, user?.role]);
  useEffect(() => {
    if (
      !panel?._id ||
      blockForAnotherEngineer ||
      panel.status !== "pendingPricing" ||
      (!isDrawingEngineerRole(user?.role) && user?.role !== "OwnerManager") ||
      project.status !== "inProgress" ||
      locking
    )
      return;
    setLocking(true);
    claimPanel(project._id, panel._id)
      .then(({ data }) =>
        setProject((current) => ({
          ...current,
          panels: current.panels.map((item) =>
            item._id === panel._id
              ? { ...item, ...data.panel, quoteStatus: "inProgress" }
              : item,
          ),
        })),
      )
      .catch((error) => showApiErrorToast(error, "تعذر حجز اللوحة."))
      .finally(() => setLocking(false));
  }, [
    locking,
    blockForAnotherEngineer,
    panel?._id,
    panel?.status,
    project._id,
    project.status,
    setProject,
    user?.role,
  ]);

  if (
    project?.status === "created" &&
    (isDrawingEngineerRole(user?.role) || user?.role === "OwnerManager")
  )
    return <div className="route-loading">جاري فتح بيانات المشروع...</div>;
  if (!panel)
    return (
      <div className="route-loading" dir="rtl">
        اللوحة غير موجودة داخل هذا المشروع.
      </div>
    );
  if (blockForAnotherEngineer)
    return (
      <section className="engineer-assignment-guard" dir="rtl">
        <div className="engineer-assignment-guard-card">
          <div className="engineer-assignment-guard-icon">
            <HiOutlineLockClosed />
          </div>
          <span className="engineer-assignment-guard-badge">
            <HiOutlineUser /> تم إسناد اللوحة من قبل
          </span>
          <h1>هذه اللوحة يعمل عليها مهندس آخر</h1>
          <p>
            حفاظًا على شغل كل مهندس ومنع تداخل التعديلات، تم إسناد اللوحة إلى
            <strong> {panel?.assignedEngineer?.name || "مهندس آخر"}</strong>.
          </p>
          <div className="engineer-assignment-guard-panel">
            <span>اللوحة</span>
            <bdi dir={getPanelNameDirection(panel?.panelName)}>
              {panel?.panelName || "لوحة بدون اسم"}
            </bdi>
          </div>
          <small>
            يمكنك العمل على لوحة أخرى متاحة لك. وإذا تم تحويل هذه اللوحة إليك،
            ستظهر أدوات العمل تلقائيًا.
          </small>
          <button type="button" onClick={() => navigate("/projects")}>
            <HiOutlineArrowLeft /> الرجوع إلى المشاريع
          </button>
        </div>
      </section>
    );
  return <ProjectWorkspace readOnly={readOnly} isMarketer={isMarketer} />;
}

export default EditProject;

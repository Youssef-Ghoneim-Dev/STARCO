import { useEffect, useState } from "react";
import { FiFilter, FiPlus, FiRefreshCw, FiSearch } from "react-icons/fi";
import { NavLink } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import StyledSelect from "../common/StyledSelect";

const defaultStatuses = [
  { value: "all", label: "All statuses" },
  { value: "draft", label: "Draft" },
  { value: "created", label: "Created" },
  { value: "inProgress", label: "In progress" },
  { value: "completed", label: "Fully completed" },
];

function ProjectsHeader({ query, onQueryChange, status, onStatusChange, onRefresh, refreshing, title = "Projects", subtitle = "Manage all your projects in one place.", searchPlaceholder = "Search by project name...", statusOptions = defaultStatuses, showCreate = true, multipleStatus = true, lockedStatusLabel = "" ,direction = "ltr", text_align="left"}) {
  const { user } = useAuth();
  const [viewport, setViewport] = useState(() => typeof window === "undefined" ? 1280 : window.innerWidth);
  useEffect(() => {
    const updateViewport = () => setViewport(window.innerWidth);
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);
  // The sidebar leaves considerably less real content width on tablets.
  // Keep the header layout deterministic here, so an older page stylesheet
  // cannot turn it back into a tall flex row or squeeze the create button.
  const compact = viewport <= 1800;
  const stackedActions = viewport <= 1200;
  const headerStyle = {
    direction,
    display: "grid",
    gridTemplateColumns: compact ? "minmax(0, 1fr)" : "minmax(230px, max-content) minmax(0, 1fr)",
    alignItems: compact ? "stretch" : "center",
    alignContent: "start",
    justifyContent: "normal",
    gap: "18px",
    height: "auto",
    minHeight: 0,
    marginBottom: "24px",
  };
  const actionsStyle = {
    display: "grid",
    width: "100%",
    minWidth: 0,
    gap: "10px",
    alignItems: "center",
    gridTemplateColumns: stackedActions
      ? "48px minmax(0, 1fr)"
      : "48px minmax(220px, 1fr) minmax(220px, 1fr) max-content",
  };
  return (
    <div className="projects-header" style={headerStyle}>
      <div style={{ direction, textAlign: text_align, minWidth: 0 }}>
        <h1>{title}</h1>

        <p>{subtitle}</p>
      </div>
      <div className="projects-header-actions" style={actionsStyle}>
        <button type="button" className="projects-refresh-btn" style={stackedActions ? { gridColumn: 1, gridRow: 2 } : undefined} onClick={onRefresh} disabled={refreshing} title="تحديث المشاريع" aria-label="تحديث المشاريع"><FiRefreshCw className={refreshing ? "is-spinning" : ""} /><span>تحديث</span></button>
        <label className="projects-search" style={stackedActions ? { gridColumn: "1 / -1", gridRow: 1 } : undefined}>
          <FiSearch />
          <input value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder={searchPlaceholder} />
        </label>
        <div className="projects-filter" style={stackedActions ? { gridColumn: 2, gridRow: 2 } : undefined}>
          <FiFilter />
          {lockedStatusLabel
            ? <div className="projects-locked-status" aria-label={`الحالة ثابتة على ${lockedStatusLabel}`}><span>الحالة ثابتة</span><strong>{lockedStatusLabel}</strong></div>
            : <StyledSelect value={status} onChange={onStatusChange} options={statusOptions} direction="ltr" multiple={multipleStatus} menuMatchParent />}
        </div>
        {showCreate && user?.role === "Marketer" && <NavLink to="/new-project" className="new-project-link" style={stackedActions ? { gridColumn: "1 / -1", gridRow: 3, width: "100%", minWidth: 0 } : undefined}>
          <button className="new-project-btn"><FiPlus />New Project</button>
        </NavLink>}
      </div>
    </div>
  );
}

export default ProjectsHeader;

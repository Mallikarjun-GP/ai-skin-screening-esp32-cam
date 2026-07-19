import React, { useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  Camera,
  ClipboardCheck,
  ClipboardList,
  History,
  FileImage,
  LogIn,
  LogOut,
  Loader2,
  LockKeyhole,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
  Upload,
  UserPlus,
  UserRound,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  ZapOff,
} from "lucide-react";
import "./styles.css";

const API_BASE_URL = window.location.origin;

const DEFAULT_ESP32_IP = "192.168.1.105";

const initialForm = {
  patient_name: "",
  age: "",
  gender: "Male",
  body_location: "",
  itch: "yes",
  pain: "no",
  symptoms: "",
  image: null,
};

const initialAuthForm = {
  full_name: "",
  email: "",
  password: "",
  role: "patient",
};

function confidencePercent(confidence) {
  const value = Number(confidence || 0);
  return value <= 1 ? value * 100 : value;
}

function modelStatusText(status) {
  if (status === "real") {
    return "Real AI model";
  }
  if (status === "dummy") {
    return "Demo prediction";
  }
  return "Model status unavailable";
}

function medicineExamplesText(medicineGuidance) {
  if (!medicineGuidance?.examples?.length) {
    return "Not available";
  }
  return medicineGuidance.examples.join(", ");
}

function isReviewedCase(caseItem) {
  return caseItem.doctor_status !== "Pending";
}

function doctorApprovalText(status) {
  if (status === "Reviewed") {
    return "Reviewed / Approved";
  }
  if (status === "Pending") {
    return "Waiting for doctor";
  }
  return status;
}

function reviewTone(status) {
  if (status === "Reviewed") {
    return "good";
  }
  if (status === "Urgent Follow-up" || status === "Needs Consultation") {
    return "danger";
  }
  return "warning";
}

function severityTone(riskLevel) {
  const risk = String(riskLevel || "").toLowerCase();
  if (risk.includes("high") || risk.includes("doctor")) {
    return "danger";
  }
  if (risk.includes("medium")) {
    return "warning";
  }
  return "good";
}

async function getPreferredCameraConstraints() {
  // Kept for potential future use — not used for ESP32-CAM flow.
  return {
    constraints: { facingMode: "environment" },
    cameraName: "Default camera",
  };
}

function App() {
  const savedSession = useMemo(() => {
    const rawSession = localStorage.getItem("skin_diagnosis_session");
    return rawSession ? JSON.parse(rawSession) : null;
  }, []);

  const [session, setSession] = useState(savedSession);
  const [authMode, setAuthMode] = useState("login");
  const [authForm, setAuthForm] = useState(initialAuthForm);
  const [authError, setAuthError] = useState("");
  const [isAuthLoading, setIsAuthLoading] = useState(false);
  const [activeView, setActiveView] = useState(
    savedSession?.user.role === "doctor" ? "doctor" : "patient",
  );
  const [form, setForm] = useState(initialForm);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [cases, setCases] = useState([]);
  const [casesError, setCasesError] = useState("");
  const [isLoadingCases, setIsLoadingCases] = useState(false);
  const [activeHistorySection, setActiveHistorySection] = useState("needs-review");
  const [reviewDrafts, setReviewDrafts] = useState({});
  const [updatingCaseId, setUpdatingCaseId] = useState(null);

  // ESP32-CAM state
  const [esp32Ip, setEsp32Ip] = useState(DEFAULT_ESP32_IP);
  const [esp32Status, setEsp32Status] = useState("idle"); // idle | checking | online | offline | capturing
  const [esp32StreamUrl, setEsp32StreamUrl] = useState(null);
  const [esp32Error, setEsp32Error] = useState("");
  const esp32ImgRef = useRef(null);

  const imagePreview = useMemo(() => {
    if (!form.image) {
      return null;
    }
    return URL.createObjectURL(form.image);
  }, [form.image]);


  function updateField(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
  }

  function updateAuthField(name, value) {
    setAuthForm((current) => ({ ...current, [name]: value }));
  }

  function authHeaders(tokenOverride) {
    return {
      Authorization: `Bearer ${tokenOverride || session?.token}`,
    };
  }

  // ── ESP32-CAM helpers ────────────────────────────────────────────────

  async function connectEsp32() {
    setEsp32Error("");
    setEsp32Status("checking");
    setEsp32StreamUrl(null);

    try {
      const response = await fetch(
        `${API_BASE_URL}/esp32/stream-check?ip=${encodeURIComponent(esp32Ip)}`,
      );
      const data = await response.json();

      if (data.online) {
        const base = esp32Ip.startsWith("http") ? esp32Ip : `http://${esp32Ip}`;
        setEsp32StreamUrl(`${base}/stream`);
        setEsp32Status("online");
      } else {
        setEsp32Status("offline");
        setEsp32Error(
          `ESP32-CAM at ${esp32Ip} did not respond. Check the IP address, power, and Wi-Fi connection.`,
        );
      }
    } catch {
      setEsp32Status("offline");
      setEsp32Error("Could not contact the backend to check ESP32-CAM status.");
    }
  }

  async function captureFromEsp32() {
    setEsp32Error("");
    setEsp32Status("capturing");

    try {
      const response = await fetch(
        `${API_BASE_URL}/esp32/capture?ip=${encodeURIComponent(esp32Ip)}`,
      );

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          errorData.detail ||
            `ESP32-CAM capture failed (HTTP ${response.status}). Check device connection.`,
        );
      }

      const blob = await response.blob();
      const capturedFile = new File(
        [blob],
        `esp32-capture-${Date.now()}.jpg`,
        { type: "image/jpeg" },
      );
      updateField("image", capturedFile);
      setEsp32Status("online");
    } catch (err) {
      setEsp32Status("online");
      setEsp32Error(err.message || "Failed to capture image from ESP32-CAM.");
    }
  }

  function disconnectEsp32() {
    setEsp32StreamUrl(null);
    setEsp32Status("idle");
    setEsp32Error("");
  }

  // ── File upload ──────────────────────────────────────────────────────

  function handleImageUpload(file) {
    if (!file) return;
    updateField("image", file);
  }

  async function submitAuth(event) {
    event.preventDefault();
    setAuthError("");
    setIsAuthLoading(true);

    const endpoint = authMode === "login" ? "/auth/login" : "/auth/register";
    const payload =
      authMode === "login"
        ? { email: authForm.email, password: authForm.password }
        : authForm;

    try {
      const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.detail || "Authentication failed.");
      }

      const data = await response.json();
      localStorage.setItem("skin_diagnosis_session", JSON.stringify(data));
      setSession(data);
      setForm((current) => ({
        ...current,
        patient_name: data.user.role === "patient" ? data.user.full_name : current.patient_name,
      }));
      setActiveView(data.user.role === "doctor" ? "doctor" : "patient");

      if (data.user.role === "doctor") {
        loadCases(data.token);
      }
    } catch (requestError) {
      setAuthError(requestError.message || "Unable to login.");
    } finally {
      setIsAuthLoading(false);
    }
  }

  async function logout() {
    if (session?.token) {
      await fetch(`${API_BASE_URL}/auth/logout`, {
        method: "POST",
        headers: authHeaders(),
      }).catch(() => {});
    }

    localStorage.removeItem("skin_diagnosis_session");
    setSession(null);
    setResult(null);
    setCases([]);
    setActiveView("patient");
  }

  async function submitCase(event) {
    event.preventDefault();
    setError("");
    setResult(null);

    if (!form.image) {
      setError("Please upload a skin image before submitting.");
      return;
    }

    const payload = new FormData();
    Object.entries(form).forEach(([key, value]) => {
      payload.append(key, value);
    });

    setIsSubmitting(true);

    try {
      const response = await fetch(`${API_BASE_URL}/predict`, {
        method: "POST",
        headers: authHeaders(),
        body: payload,
      });

      if (!response.ok) {
        throw new Error("Backend rejected the request. Please check all fields.");
      }

      const data = await response.json();
      setResult(data);
    } catch (requestError) {
      setError(
        requestError.message ||
          "Unable to connect to backend. Make sure FastAPI is running on port 8000.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function loadCases(tokenOverride) {
    setCasesError("");
    setIsLoadingCases(true);

    try {
      const response = await fetch(`${API_BASE_URL}/cases`, {
        headers: authHeaders(tokenOverride),
      });

      if (!response.ok) {
        throw new Error("Unable to load cases from backend.");
      }

      const data = await response.json();
      setCases(data);
    } catch (requestError) {
      setCasesError(
        requestError.message ||
          "Could not connect to backend. Make sure FastAPI is running.",
      );
    } finally {
      setIsLoadingCases(false);
    }
  }

  function openDoctorView() {
    setActiveView("doctor");
    loadCases();
  }

  async function loadHistory(view, tokenOverride) {
    setCasesError("");
    setIsLoadingCases(true);
    setActiveView(view);

    const endpoint = view === "patient-history" ? "/my-cases" : "/cases";

    try {
      const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        headers: authHeaders(tokenOverride),
      });

      if (!response.ok) {
        throw new Error("Unable to load case history from backend.");
      }

      const data = await response.json();
      setCases(data);
    } catch (requestError) {
      setCasesError(
        requestError.message ||
          "Could not connect to backend. Make sure FastAPI is running.",
      );
    } finally {
      setIsLoadingCases(false);
    }
  }

  function renderCaseDetails(caseItem, options = {}) {
    const showPatientOwner = options.showPatientOwner ?? true;
    const showHighlights = options.showHighlights ?? false;
    const approvalTone = reviewTone(caseItem.doctor_status);
    const caseSeverityTone = severityTone(caseItem.risk_level);

    return (
      <>
        {showHighlights && (
          <div className="case-highlight-row">
            <div className={`case-highlight highlight-${approvalTone}`}>
              <strong>Doctor Approval</strong>
              <span>{doctorApprovalText(caseItem.doctor_status)}</span>
            </div>
            <div className={`case-highlight highlight-${caseSeverityTone}`}>
              <strong>Severity</strong>
              <span>{caseItem.risk_level}</span>
            </div>
            <div className={`case-highlight highlight-${approvalTone}`}>
              <strong>Doctor Words</strong>
              <span>{caseItem.doctor_notes || "Doctor review is pending."}</span>
            </div>
          </div>
        )}

        <div className="case-grid">
          {showPatientOwner && (
            <div>
              <strong>Patient</strong>
              <span>{caseItem.patient_name}, {caseItem.age}, {caseItem.gender}</span>
            </div>
          )}
          <div>
            <strong>Location</strong>
            <span>{caseItem.body_location}</span>
          </div>
          <div>
            <strong>Itching</strong>
            <span>{caseItem.itch}</span>
          </div>
          <div>
            <strong>Pain</strong>
            <span>{caseItem.pain}</span>
          </div>
          <div>
            <strong>Case ID</strong>
            <span>#{caseItem.id}</span>
          </div>
          <div>
            <strong>Date</strong>
            <span>{caseItem.created_at}</span>
          </div>
        </div>

        <p className="symptom-text">
          <strong>Symptoms:</strong> {caseItem.symptoms || "No extra symptoms entered"}
        </p>

        {caseItem.doctor_reason && (
          <p className="medical-warning">{caseItem.doctor_reason}</p>
        )}

        {caseItem.medicine_guidance && (
          <div className="medicine-panel compact">
            <h4>Medicine Guidance</h4>
            <p><strong>Category:</strong> {caseItem.medicine_guidance.category}</p>
            <p>{caseItem.medicine_guidance.instruction}</p>
            <small className="medicine-examples">
              Examples: {medicineExamplesText(caseItem.medicine_guidance)}
            </small>
            <small>Final medicine or prescription should be verified by a doctor.</small>
          </div>
        )}

        {caseItem.top_3_predictions?.length > 0 && (
          <div className="top-predictions compact">
            <h4>Confidence Scores</h4>
            {caseItem.top_3_predictions.map((item) => (
              <div className="prediction-row" key={`${caseItem.id}-${item.disease}`}>
                <span>{item.disease}</span>
                <strong>{confidencePercent(item.confidence).toFixed(1)}%</strong>
              </div>
            ))}
          </div>
        )}
      </>
    );
  }

  function renderHistoryPage(role) {
    const isPatientHistory = role === "patient";
    const title = isPatientHistory ? "Patient Case History" : "Doctor Case History";
    const emptyTitle = isPatientHistory ? "No submitted cases yet" : "No case history yet";
    const emptyText = isPatientHistory
      ? "Submit a skin screening case first, then open history again."
      : "Patient submissions will appear here after they are created.";
    const needsReviewCases = cases.filter((caseItem) => !isReviewedCase(caseItem));
    const reviewedCases = cases.filter((caseItem) => isReviewedCase(caseItem));
    const historySections = {
      "needs-review": {
        title: "Needs Doctor Review",
        text: isPatientHistory
          ? "Cases waiting for the doctor approval and notes."
          : "New cases that still need doctor approval and notes.",
        cases: needsReviewCases,
        emptyMessage: "No cases are waiting for review.",
        tone: "warning",
      },
      reviewed: {
        title: "Reviewed Cases",
        text: isPatientHistory
          ? "Cases where the doctor has responded with status or advice."
          : "Cases where a doctor status has already been saved.",
        cases: reviewedCases,
        emptyMessage: "No reviewed cases yet.",
        tone: "good",
      },
    };
    const selectedHistorySection = historySections[activeHistorySection];

    function renderHistoryCard(caseItem) {
      return (
        <article className={`history-card history-card-${severityTone(caseItem.risk_level)}`} key={caseItem.id}>
          <div className="history-image-wrap">
            <img
              className="case-image"
              src={`${API_BASE_URL}${caseItem.image_path}`}
              alt={`Skin case ${caseItem.id}`}
            />
          </div>

          <div className="case-content">
            <h3>{caseItem.disease || caseItem.predicted_disease}</h3>
            <p className="confidence">{confidencePercent(caseItem.confidence).toFixed(1)}% confidence</p>
            <span className={`model-status model-${caseItem.model_status || "unknown"}`}>
              {modelStatusText(caseItem.model_status)}
            </span>

            {renderCaseDetails(caseItem, {
              showHighlights: true,
              showPatientOwner: true,
            })}
          </div>
        </article>
      );
    }

    function renderHistorySection(sectionTitle, sectionText, sectionCases, emptyMessage, sectionTone) {
      return (
        <section className={`history-section history-section-${sectionTone}`}>
          <div className="history-section-header">
            <div>
              <h3>{sectionTitle}</h3>
              <p>{sectionText}</p>
            </div>
            <span>{sectionCases.length}</span>
          </div>

          {sectionCases.length === 0 ? (
            <div className="history-section-empty">{emptyMessage}</div>
          ) : (
            <div className="history-list">
              {sectionCases.map((caseItem) => renderHistoryCard(caseItem))}
            </div>
          )}
        </section>
      );
    }

    return (
      <section className="history-page">
        <div className="dashboard-header">
          <div className="section-title">
            <History size={22} />
            <h2>{title}</h2>
          </div>
          <div className="history-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={() => setActiveView(isPatientHistory ? "patient" : "doctor")}
            >
              Back
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => loadHistory(isPatientHistory ? "patient-history" : "doctor-history")}
            >
              {isLoadingCases ? <Loader2 className="spin" size={18} /> : <RefreshCw size={18} />}
              Refresh History
            </button>
          </div>
        </div>

        {casesError && <p className="error-message">{casesError}</p>}

        {cases.length === 0 && !isLoadingCases ? (
          <div className="empty-state">
            <History size={44} />
            <h3>{emptyTitle}</h3>
            <p>{emptyText}</p>
          </div>
        ) : (
          <div className="history-sections">
            <div className="history-section-tabs" aria-label="Case history sections">
              <button
                className={activeHistorySection === "needs-review" ? "active warning" : "warning"}
                type="button"
                onClick={() => setActiveHistorySection("needs-review")}
              >
                Needs Doctor Review
                <span>{needsReviewCases.length}</span>
              </button>
              <button
                className={activeHistorySection === "reviewed" ? "active good" : "good"}
                type="button"
                onClick={() => setActiveHistorySection("reviewed")}
              >
                Reviewed Cases
                <span>{reviewedCases.length}</span>
              </button>
            </div>

            {renderHistorySection(
              selectedHistorySection.title,
              selectedHistorySection.text,
              selectedHistorySection.cases,
              selectedHistorySection.emptyMessage,
              selectedHistorySection.tone,
            )}
          </div>
        )}
      </section>
    );
  }

  function updateReviewDraft(caseId, field, value) {
    setReviewDrafts((current) => ({
      ...current,
      [caseId]: {
        doctor_status: current[caseId]?.doctor_status || "Reviewed",
        doctor_notes: current[caseId]?.doctor_notes || "",
        [field]: value,
      },
    }));
  }

  async function submitReview(caseId) {
    const draft = reviewDrafts[caseId] || {
      doctor_status: "Reviewed",
      doctor_notes: "",
    };

    setUpdatingCaseId(caseId);
    setCasesError("");

    try {
      const response = await fetch(`${API_BASE_URL}/cases/${caseId}/review`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders(),
        },
        body: JSON.stringify(draft),
      });

      if (!response.ok) {
        throw new Error("Unable to update doctor review.");
      }

      const updatedCase = await response.json();
      setCases((current) =>
        current.map((caseItem) => (caseItem.id === caseId ? updatedCase : caseItem)),
      );
    } catch (requestError) {
      setCasesError(requestError.message || "Review update failed.");
    } finally {
      setUpdatingCaseId(null);
    }
  }

  function speakReport() {
    if (!result || !("speechSynthesis" in window)) {
      return;
    }

    window.speechSynthesis.cancel();

    const reportText =
      result.voice_text ||
      [
        `Screening report for ${result.patient_name}.`,
        `Possible condition is ${result.disease || result.predicted_disease}.`,
        `Confidence is ${confidencePercent(result.confidence).toFixed(1)} percent.`,
        `Risk level is ${result.risk_level}.`,
        result.recommendation,
        `Doctor review status is ${result.doctor_status}.`,
      ].join(" ");

    const utterance = new SpeechSynthesisUtterance(reportText);
    utterance.rate = 0.92;
    utterance.pitch = 1;
    window.speechSynthesis.speak(utterance);
  }

  function stopVoiceReport() {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  return (
    <main className="app-shell">
      <section className="intro-panel">
        <div>
          <p className="eyebrow">AI / ML Computer Vision</p>
          <h1>AI Skin Disease Screening</h1>
          <p className="intro-copy">
            Patient image and symptom data are analyzed by a trained skin-disease
            classification model, then routed to a doctor for review.
          </p>
        </div>
        <div className="status-strip" aria-label="Project status">
          <span>
            <Camera size={18} />
            Camera Input
          </span>
          <span>
            <Activity size={18} />
            AI Screening
          </span>
          <span>
            <Stethoscope size={18} />
            Doctor Review
          </span>
        </div>
      </section>

      {!session ? (
        <section className="auth-layout">
          <form className="auth-card" onSubmit={submitAuth}>
            <div className="section-title">
              <LockKeyhole size={22} />
              <h2>{authMode === "login" ? "Login" : "Create Account"}</h2>
            </div>

            {authMode === "register" && (
              <>
                <label>
                  Full Name
                  <input
                    required
                    type="text"
                    value={authForm.full_name}
                    onChange={(event) => updateAuthField("full_name", event.target.value)}
                    placeholder="Enter full name"
                  />
                </label>

                <label>
                  Account Type
                  <select
                    value={authForm.role}
                    onChange={(event) => updateAuthField("role", event.target.value)}
                  >
                    <option value="patient">Patient</option>
                    <option value="doctor">Doctor</option>
                  </select>
                </label>
              </>
            )}

            <label>
              Email
              <input
                required
                type="email"
                value={authForm.email}
                onChange={(event) => updateAuthField("email", event.target.value)}
                placeholder="name@example.com"
              />
            </label>

            <label>
              Password
              <input
                required
                minLength="6"
                type="password"
                value={authForm.password}
                onChange={(event) => updateAuthField("password", event.target.value)}
                placeholder="Minimum 6 characters"
              />
            </label>

            {authError && <p className="error-message">{authError}</p>}

            <button className="submit-button" type="submit" disabled={isAuthLoading}>
              {isAuthLoading ? (
                <Loader2 className="spin" size={20} />
              ) : authMode === "login" ? (
                <LogIn size={20} />
              ) : (
                <UserPlus size={20} />
              )}
              {authMode === "login" ? "Login" : "Create Account"}
            </button>

            <button
              className="link-button"
              type="button"
              onClick={() => {
                setAuthError("");
                setAuthMode(authMode === "login" ? "register" : "login");
              }}
            >
              {authMode === "login"
                ? "Need an account? Sign up"
                : "Already have an account? Login"}
            </button>
          </form>

          <div className="auth-info">
            <h2>Role Based Access</h2>
            <p>
              Patients can submit screening cases. Doctors can view submitted
              cases and save validation notes.
            </p>
            <div className="auth-info-grid">
              <span>Patient privacy</span>
              <span>Doctor review</span>
              <span>Token login</span>
              <span>Password hashing</span>
            </div>
          </div>
        </section>
      ) : (
      <>
      <div className="account-strip">
        <span>
          Logged in as <strong>{session.user.full_name}</strong> ({session.user.role})
        </span>
        <button className="secondary-button" type="button" onClick={logout}>
          <LogOut size={18} />
          Logout
        </button>
      </div>

      <nav className="view-switcher" aria-label="Application views">
        {session.user.role === "patient" && (
        <>
          <button
            className={activeView === "patient" ? "active" : ""}
            type="button"
            onClick={() => setActiveView("patient")}
          >
            <UserRound size={18} />
            Patient App
          </button>
          <button
            className={activeView === "patient-history" ? "active" : ""}
            type="button"
            onClick={() => {
              setActiveHistorySection("needs-review");
              loadHistory("patient-history");
            }}
          >
            <History size={18} />
            Show History
          </button>
        </>
        )}
        {session.user.role === "doctor" && (
        <>
          <button
            className={activeView === "doctor" ? "active" : ""}
            type="button"
            onClick={openDoctorView}
          >
            <Stethoscope size={18} />
            Doctor Dashboard
          </button>
          <button
            className={activeView === "doctor-history" ? "active" : ""}
            type="button"
            onClick={() => {
              setActiveHistorySection("needs-review");
              loadHistory("doctor-history");
            }}
          >
            <History size={18} />
            Show History
          </button>
        </>
        )}
      </nav>

      {activeView === "patient" && session.user.role === "patient" ? (
      <section className="workspace-grid">
        <form className="patient-form" onSubmit={submitCase}>
          <div className="section-title">
            <UserRound size={22} />
            <h2>Patient Details</h2>
          </div>

          <label>
            Patient Name
            <input
              required
              type="text"
              value={form.patient_name}
              onChange={(event) => updateField("patient_name", event.target.value)}
              placeholder="Enter patient name"
            />
          </label>

          <div className="field-row">
            <label>
              Age
              <input
                required
                min="1"
                max="120"
                type="number"
                value={form.age}
                onChange={(event) => updateField("age", event.target.value)}
                placeholder="21"
              />
            </label>

            <label>
              Gender
              <select
                value={form.gender}
                onChange={(event) => updateField("gender", event.target.value)}
              >
                <option>Male</option>
                <option>Female</option>
                <option>Other</option>
              </select>
            </label>
          </div>

          <label>
            Affected Body Location
            <input
              required
              type="text"
              value={form.body_location}
              onChange={(event) => updateField("body_location", event.target.value)}
              placeholder="Arm, face, neck, leg..."
            />
          </label>

          <div className="field-row">
            <label>
              Itching
              <select
                value={form.itch}
                onChange={(event) => updateField("itch", event.target.value)}
              >
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </label>

            <label>
              Pain
              <select
                value={form.pain}
                onChange={(event) => updateField("pain", event.target.value)}
              >
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </select>
            </label>
          </div>

          <label>
            Symptoms
            <textarea
              value={form.symptoms}
              onChange={(event) => updateField("symptoms", event.target.value)}
              placeholder="Describe redness, swelling, circular patches, spreading, fever, etc."
            />
          </label>

          <label className="upload-box">
            <input
              type="file"
              accept="image/png,image/jpeg"
              onChange={(event) => handleImageUpload(event.target.files[0])}
            />
            <span>
              <Upload size={20} />
              Upload Skin Image
            </span>
            <small>{form.image ? form.image.name : "JPG or PNG image"}</small>
          </label>

          {/* ── ESP32-CAM Panel ── */}
          <div className="camera-panel esp32-panel">
            <div className="camera-panel-header">
              <Camera size={20} />
              <strong>ESP32-CAM Capture</strong>
              <span className={`esp32-badge esp32-badge-${esp32Status}`}>
                {esp32Status === "online" || esp32Status === "capturing" ? (
                  <><Wifi size={13} /> Connected</>
                ) : esp32Status === "offline" ? (
                  <><WifiOff size={13} /> Offline</>
                ) : esp32Status === "checking" ? (
                  <><Loader2 size={13} className="spin" /> Checking…</>
                ) : (
                  <><ZapOff size={13} /> Not connected</>
                )}
              </span>
            </div>

            <p className="camera-device-status">
              Enter the ESP32-CAM IP address (shown on the Arduino Serial Monitor after boot).
            </p>

            <div className="esp32-ip-row">
              <input
                type="text"
                className="esp32-ip-input"
                value={esp32Ip}
                onChange={(e) => setEsp32Ip(e.target.value.trim())}
                placeholder="e.g. 192.168.1.105"
                aria-label="ESP32-CAM IP address"
              />
              {esp32Status === "idle" || esp32Status === "offline" ? (
                <button
                  className="camera-button primary"
                  type="button"
                  onClick={connectEsp32}
                  disabled={!esp32Ip}
                >
                  <Wifi size={16} />
                  Connect
                </button>
              ) : (
                <button
                  className="camera-button"
                  type="button"
                  onClick={disconnectEsp32}
                >
                  <WifiOff size={16} />
                  Disconnect
                </button>
              )}
            </div>

            {/* Live MJPEG stream preview — img tag bypasses CORS for display */}
            {esp32StreamUrl && (
              <div className="esp32-stream-wrap">
                <img
                  ref={esp32ImgRef}
                  className="camera-preview"
                  src={esp32StreamUrl}
                  alt="ESP32-CAM live stream"
                  onError={() => {
                    setEsp32Error("Stream lost. Check device connection and refresh.");
                    setEsp32Status("offline");
                    setEsp32StreamUrl(null);
                  }}
                />
                <div className="camera-actions">
                  <button
                    className="camera-button primary"
                    type="button"
                    onClick={captureFromEsp32}
                    disabled={esp32Status === "capturing"}
                  >
                    {esp32Status === "capturing" ? (
                      <Loader2 size={16} className="spin" />
                    ) : (
                      <Camera size={16} />
                    )}
                    {esp32Status === "capturing" ? "Capturing…" : "Capture Snapshot"}
                  </button>
                  <button
                    className="camera-button"
                    type="button"
                    onClick={captureFromEsp32}
                    disabled={esp32Status === "capturing"}
                  >
                    <RefreshCw size={16} />
                    Retake
                  </button>
                </div>
              </div>
            )}

            {esp32Status === "checking" && !esp32StreamUrl && (
              <div className="esp32-connecting">
                <Loader2 size={28} className="spin" />
                <span>Connecting to ESP32-CAM at {esp32Ip}…</span>
              </div>
            )}

            {form.image && form.image.name.startsWith("esp32-") && (
              <p className="esp32-captured-label">
                ✓ Snapshot captured: <strong>{form.image.name}</strong>
              </p>
            )}

            {esp32Error && <p className="error-message">{esp32Error}</p>}

            <div className="esp32-help">
              <small>
                <strong>ESP32-CAM setup:</strong> Flash with the{" "}
                <em>CameraWebServer</em> sketch in Arduino IDE. Set your Wi-Fi credentials,
                upload, then read the IP from the Serial Monitor (115200 baud).
                The stream URL will be <code>http://&lt;ip&gt;/stream</code> and
                the snapshot URL <code>http://&lt;ip&gt;/capture</code>.
              </small>
            </div>
          </div>

          {error && <p className="error-message">{error}</p>}

          <button className="submit-button" type="submit" disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className="spin" size={20} /> : <ClipboardCheck size={20} />}
            {isSubmitting ? "Submitting Case" : "Submit For Screening"}
          </button>
        </form>

        <aside className="result-panel">
          <div className="section-title">
            <ShieldAlert size={22} />
            <h2>Screening Result</h2>
          </div>

          {imagePreview ? (
            <div className="image-preview-wrap">
              <img className="preview-image" src={imagePreview} alt="Selected skin area" />
            </div>
          ) : (
            <div className="empty-preview">
              <FileImage size={42} />
              <span>Image preview will appear here</span>
            </div>
          )}

          {result ? (
            <div className="result-card">
              <span className={`risk-pill risk-${result.risk_level.toLowerCase().replaceAll(" ", "-")}`}>
                {result.risk_level}
              </span>
              <h3>{result.disease || result.predicted_disease}</h3>
              <p className="confidence">{confidencePercent(result.confidence).toFixed(1)}% confidence</p>
              <span className={`model-status model-${result.model_status || "unknown"}`}>
                {modelStatusText(result.model_status)}
              </span>
              <p>{result.recommendation}</p>
              {result.doctor_reason && (
                <p className="doctor-reason">{result.doctor_reason}</p>
              )}
              {result.medicine_guidance && (
                <div className="medicine-panel">
                  <h4>Medicine Guidance</h4>
                  <p><strong>Category:</strong> {result.medicine_guidance.category}</p>
                  <p><strong>Examples:</strong> {result.medicine_guidance.examples.join(", ")}</p>
                  <p>{result.medicine_guidance.instruction}</p>
                  <small>Final medicine or prescription should be verified by a doctor.</small>
                </div>
              )}
              {result.top_3_predictions?.length > 0 && (
                <div className="top-predictions">
                  <h4>Top 3 Predictions</h4>
                  {result.top_3_predictions.map((item) => (
                    <div className="prediction-row" key={item.disease}>
                      <span>{item.disease}</span>
                      <strong>{confidencePercent(item.confidence).toFixed(1)}%</strong>
                    </div>
                  ))}
                </div>
              )}
              <dl>
                <div>
                  <dt>Case ID</dt>
                  <dd>{result.id}</dd>
                </div>
                <div>
                  <dt>Doctor Status</dt>
                  <dd>{result.doctor_status}</dd>
                </div>
              </dl>
              <div className="voice-actions">
                <button className="voice-button" type="button" onClick={speakReport}>
                  <Volume2 size={18} />
                  Play Voice Report
                </button>
                <button className="voice-button quiet" type="button" onClick={stopVoiceReport}>
                  <VolumeX size={18} />
                  Stop
                </button>
              </div>
            </div>
          ) : (
            <p className="muted">
              Submit a patient case to see the backend response.
            </p>
          )}
        </aside>
      </section>
      ) : activeView === "patient-history" && session.user.role === "patient" ? (
        renderHistoryPage("patient")
      ) : activeView === "doctor-history" && session.user.role === "doctor" ? (
        renderHistoryPage("doctor")
      ) : (
        <section className="doctor-dashboard">
          <div className="dashboard-header">
            <div className="section-title">
              <ClipboardList size={22} />
              <h2>Doctor Dashboard</h2>
            </div>
            <button className="secondary-button" type="button" onClick={loadCases}>
              {isLoadingCases ? <Loader2 className="spin" size={18} /> : <RefreshCw size={18} />}
              Refresh Cases
            </button>
          </div>

          {casesError && <p className="error-message">{casesError}</p>}

          {cases.length === 0 && !isLoadingCases ? (
            <div className="empty-state">
              <Stethoscope size={44} />
              <h3>No cases yet</h3>
              <p>Submit a patient case first, then refresh this dashboard.</p>
            </div>
          ) : (
            <div className="case-list">
              {cases.map((caseItem) => {
                const draft = reviewDrafts[caseItem.id] || {
                  doctor_status: caseItem.doctor_status,
                  doctor_notes: caseItem.doctor_notes || "",
                };

                return (
                  <article className="case-card" key={caseItem.id}>
                    <img
                      className="case-image"
                      src={`${API_BASE_URL}${caseItem.image_path}`}
                      alt={`Case ${caseItem.id}`}
                    />

                    <div className="case-content">
                      <div className="case-topline">
                        <span className={`risk-pill risk-${caseItem.risk_level.toLowerCase().replaceAll(" ", "-")}`}>
                          {caseItem.risk_level}
                        </span>
                        <span className="case-date">{caseItem.created_at}</span>
                      </div>

                      <h3>{caseItem.disease || caseItem.predicted_disease}</h3>
                      <p className="confidence">{confidencePercent(caseItem.confidence).toFixed(1)}% confidence</p>
                      <span className={`model-status model-${caseItem.model_status || "unknown"}`}>
                        {modelStatusText(caseItem.model_status)}
                      </span>

                      {renderCaseDetails(caseItem)}

                      <div className="review-box">
                        <label>
                          Review Status
                          <select
                            value={draft.doctor_status}
                            onChange={(event) =>
                              updateReviewDraft(caseItem.id, "doctor_status", event.target.value)
                            }
                          >
                            <option>Pending</option>
                            <option>Reviewed</option>
                            <option>Needs Consultation</option>
                            <option>Urgent Follow-up</option>
                          </select>
                        </label>

                        <label>
                          Doctor Notes
                          <textarea
                            value={draft.doctor_notes}
                            onChange={(event) =>
                              updateReviewDraft(caseItem.id, "doctor_notes", event.target.value)
                            }
                            placeholder="Add validation notes or next action"
                          />
                        </label>

                        <button
                          className="submit-button"
                          type="button"
                          onClick={() => submitReview(caseItem.id)}
                          disabled={updatingCaseId === caseItem.id}
                        >
                          {updatingCaseId === caseItem.id ? (
                            <Loader2 className="spin" size={20} />
                          ) : (
                            <ClipboardCheck size={20} />
                          )}
                          Save Doctor Review
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
      </>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);

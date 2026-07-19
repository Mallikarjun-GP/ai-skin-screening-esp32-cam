from sqlite3 import IntegrityError
import os

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
import requests

from app.config import APP_NAME, FRONTEND_ASSETS_DIR, FRONTEND_DIST_DIR, UPLOAD_DIR
from app.database import (
    create_case,
    create_token,
    create_user,
    delete_token,
    get_case,
    get_user_by_email,
    get_user_by_token,
    init_db,
    link_case_to_telegram_chat,
    list_cases,
    list_cases_for_user,
    update_case_review,
)
from app.schemas import (
    AuthResponse,
    CaseResponse,
    ReviewRequest,
    TelegramCaseLinkRequest,
    UserCreate,
    UserLogin,
    UserResponse,
)
from app.services.auth import create_auth_token, hash_password, verify_password
from app.services.prediction import predict_skin_disease
from app.services.recommendations import build_backend_result
from app.services.storage import save_upload_file


app = FastAPI(title=APP_NAME)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

@app.on_event("startup")
def on_startup() -> None:
    init_db()
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")

if FRONTEND_ASSETS_DIR.exists():
    app.mount("/app/assets", StaticFiles(directory=FRONTEND_ASSETS_DIR), name="frontend-assets")


def _extract_token(authorization: str | None) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Login required")
    return authorization.removeprefix("Bearer ").strip()


def get_current_user(authorization: str | None = Header(None)) -> dict:
    token = _extract_token(authorization)
    user = get_user_by_token(token)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired login")
    return user


def require_patient(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "patient":
        raise HTTPException(status_code=403, detail="Patient account required")
    return user


def require_doctor(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "doctor":
        raise HTTPException(status_code=403, detail="Doctor account required")
    return user


def send_telegram_review_notification(case: dict) -> None:
    telegram_chat_id = case.get("telegram_chat_id")
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    if not telegram_chat_id or not bot_token:
        return

    doctor_notes = case.get("doctor_notes") or "No extra doctor notes were added."
    message = (
        "Doctor review updated.\n\n"
        f"Case ID: {case['id']}\n"
        f"Patient: {case['patient_name']}\n"
        f"Disease: {case.get('disease') or case.get('predicted_disease')}\n"
        f"Doctor status: {case['doctor_status']}\n"
        f"Doctor says: {doctor_notes}\n\n"
        "Open the web app history page to see the full case."
    )

    try:
        requests.post(
            f"https://api.telegram.org/bot{bot_token}/sendMessage",
            json={"chat_id": telegram_chat_id, "text": message},
            timeout=20,
        )
    except requests.RequestException:
        pass


@app.get("/")
def health_check() -> dict:
    return {
        "message": "AI Skin Diagnosis API is running",
        "docs": "/docs",
    }


@app.get("/esp32/capture")
def esp32_capture(ip: str = Query(..., description="ESP32-CAM IP address, e.g. 192.168.1.105")) -> Response:
    """
    Proxy a JPEG snapshot from the ESP32-CAM.
    The browser calls this endpoint to avoid direct CORS issues with the ESP32-CAM.
    The ESP32-CAM must be running the CameraWebServer sketch and reachable from the server.
    """
    base = ip if ip.startswith("http") else f"http://{ip}"
    capture_url = f"{base}/capture"
    try:
        esp_response = requests.get(capture_url, timeout=10, stream=False)
        esp_response.raise_for_status()
    except requests.RequestException as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not reach ESP32-CAM at {capture_url}: {exc}",
        )
    return Response(
        content=esp_response.content,
        media_type="image/jpeg",
        headers={"Cache-Control": "no-cache, no-store"},
    )


@app.get("/esp32/stream-check")
def esp32_stream_check(ip: str = Query(..., description="ESP32-CAM IP address")) -> dict:
    """
    Verify that the ESP32-CAM is reachable by requesting a single JPEG frame.
    Returns {"online": true} if the device responds, {"online": false} otherwise.
    """
    base = ip if ip.startswith("http") else f"http://{ip}"
    try:
        r = requests.get(f"{base}/capture", timeout=5)
        r.raise_for_status()
        return {"online": True, "ip": ip}
    except requests.RequestException:
        return {"online": False, "ip": ip}


@app.get("/app")
@app.get("/app/")
def patient_app() -> FileResponse:
    index_file = FRONTEND_DIST_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(
            status_code=404,
            detail="Frontend build not found. Run npm.cmd run build inside the frontend folder.",
        )
    return FileResponse(index_file)


@app.post("/auth/register", response_model=AuthResponse)
def register_user(user_data: UserCreate) -> dict:
    role = user_data.role.lower()
    if role not in ["patient", "doctor"]:
        raise HTTPException(status_code=400, detail="Role must be patient or doctor")

    try:
        user = create_user(
            full_name=user_data.full_name.strip(),
            email=user_data.email.strip(),
            password_hash=hash_password(user_data.password),
            role=role,
        )
    except IntegrityError:
        raise HTTPException(status_code=409, detail="Email is already registered")

    token = create_auth_token()
    create_token(token, user["id"])
    return {"token": token, "user": user}


@app.post("/auth/login", response_model=AuthResponse)
def login_user(credentials: UserLogin) -> dict:
    stored_user = get_user_by_email(credentials.email.strip())
    if not stored_user or not verify_password(credentials.password, stored_user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    user = {
        "id": stored_user["id"],
        "full_name": stored_user["full_name"],
        "email": stored_user["email"],
        "role": stored_user["role"],
        "created_at": stored_user["created_at"],
    }
    token = create_auth_token()
    create_token(token, user["id"])
    return {"token": token, "user": user}


@app.get("/auth/me", response_model=UserResponse)
def read_current_user(user: dict = Depends(get_current_user)) -> dict:
    return user


@app.post("/auth/logout")
def logout_user(authorization: str | None = Header(None)) -> dict:
    token = _extract_token(authorization)
    delete_token(token)
    return {"message": "Logged out"}


@app.post("/predict", response_model=CaseResponse)
async def predict_case(
    patient_name: str = Form(...),
    age: int = Form(...),
    gender: str = Form(...),
    body_location: str = Form(...),
    itch: str = Form(...),
    pain: str = Form(...),
    symptoms: str | None = Form(None),
    image: UploadFile = File(...),
    user: dict = Depends(require_patient),
) -> dict:
    image_path = await save_upload_file(image)
    prediction = predict_skin_disease(image_path)
    backend_result = build_backend_result(prediction)
    medicine = backend_result["medicine_guidance"]
    recommendation = (
        f"{medicine['category']}: {medicine['instruction']} "
        f"{backend_result['doctor_reason']}"
    )

    case = create_case(
        {
            "user_id": user["id"],
            "patient_name": patient_name,
            "age": age,
            "gender": gender,
            "body_location": body_location,
            "itch": itch,
            "pain": pain,
            "symptoms": symptoms,
            "image_path": f"/uploads/{image_path.name}",
            "predicted_disease": backend_result["disease"],
            "confidence": backend_result["confidence"],
            "risk_level": backend_result["risk_level"],
            "top_3_predictions": backend_result["top_3_predictions"],
            "needs_doctor_review": backend_result["needs_doctor_review"],
            "doctor_reason": backend_result["doctor_reason"],
            "medicine_guidance": backend_result["medicine_guidance"],
            "voice_text": backend_result["voice_text"],
            "model_status": backend_result["model_status"],
            "recommendation": recommendation,
            "doctor_status": "Pending",
            "doctor_notes": None,
        }
    )

    return case


@app.get("/cases", response_model=list[CaseResponse])
def get_cases(user: dict = Depends(require_doctor)) -> list[dict]:
    return list_cases()


@app.get("/my-cases", response_model=list[CaseResponse])
def get_my_cases(user: dict = Depends(require_patient)) -> list[dict]:
    return list_cases_for_user(user["id"])


@app.get("/cases/{case_id}", response_model=CaseResponse)
def get_case_by_id(case_id: int, user: dict = Depends(get_current_user)) -> dict:
    case = get_case(case_id)
    if not case:
        raise HTTPException(status_code=404, detail="Case not found")
    if user["role"] == "patient" and case.get("user_id") != user["id"]:
        raise HTTPException(status_code=403, detail="You can only view your own cases")
    return case


@app.post("/telegram/cases/{case_id}/link")
def link_telegram_case(
    case_id: int,
    link_request: TelegramCaseLinkRequest,
    user: dict = Depends(require_patient),
) -> dict:
    case = link_case_to_telegram_chat(
        case_id=case_id,
        user_id=user["id"],
        telegram_chat_id=link_request.chat_id,
    )
    if not case:
        raise HTTPException(status_code=404, detail="Case not found for this patient")
    return {"message": "Telegram chat linked to case", "case_id": case_id}


@app.post("/cases/{case_id}/review", response_model=CaseResponse)
def review_case(case_id: int, review: ReviewRequest, user: dict = Depends(require_doctor)) -> dict:
    case = update_case_review(
        case_id=case_id,
        doctor_status=review.doctor_status,
        doctor_notes=review.doctor_notes,
    )
    if not case:
        raise HTTPException(status_code=404, detail="Case not found")
    send_telegram_review_notification(case)
    return case

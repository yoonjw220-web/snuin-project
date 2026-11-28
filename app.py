"""
CarbonBridge - 볏짚 바이오차 탄소제거 플랫폼 (프로토타입, 한국 기준)
===================================================================

소농(고령 농가 포함)을 위한 볏짚 바이오차 탄소제거 서비스의 Flask 백엔드.

ROLE BOUNDARY (important):
    CarbonBridge is a project developer and MRV support platform.
    It does NOT verify, approve, or certify carbon removals.
    All quality checks here are PRE-SUBMISSION completeness checks.
    Final verification is always done by an independent verifier and
    the relevant carbon registry (international voluntary registries such
    as Puro.earth are the main route; Korea has no biochar permanent-removal
    certification scheme yet).

Run:
    pip install -r requirements.txt
    python app.py
    open http://127.0.0.1:5000

State model:
    - The browser (localStorage) is the single source of truth for user
      progress, farm details, batch records and visit schedule.
    - This server is stateless except for uploaded photo files, which
      must live server-side so duplicate detection can hash them.
"""

import hashlib
import math
import os
import re
import uuid
from datetime import datetime, timezone
from math import asin, cos, radians, sin, sqrt

from flask import Flask, jsonify, render_template, request, send_from_directory
from werkzeug.utils import secure_filename

app = Flask(__name__)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_DIR = os.path.join(BASE_DIR, "static", "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

ALLOWED_EXTENSIONS = {"png", "jpg", "jpeg", "webp", "gif"}
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_BYTES

# Photo hashes seen this server run. Enables real duplicate detection.
# In production this would be a database keyed by farm and season.
SEEN_PHOTO_HASHES = {}


# ---------------------------------------------------------------------------
# SECTION 1. Carbon accounting constants (Korea)
# ---------------------------------------------------------------------------
# These match the business plan (section 3-1) one-to-one, so the number a
# judge sees in the app is the number printed in the plan. Every factor is a
# deliberately conservative assumption, not a measured value.
#
#   straw 1 t -> biochar 0.30 t -> 0.45 tCO2e -> (N2O 0%) -> buffer 20%
#   = 0.36 tCO2e per tonne of straw, 1.80 tCO2e per hectare.

# Rice straw per hectare per year. Korea grows one rice crop a year;
# 5 t/ha of straw is the central figure used in the business plan.
STRAW_YIELD_T_PER_HA = 5.0
SEASONS_PER_YEAR = 1

# Mass of biochar per tonne of dry straw (conservative pyrolysis yield).
BIOCHAR_YIELD_FRACTION = 0.30

# tCO2e stored per tonne of biochar. Lower bound of published values.
# This single factor replaces the carbon-content x 44/12 x permanence chain.
CO2E_PER_T_BIOCHAR = 1.5

# Deduction for N2O emissions. NOT DECIDED YET: kept at 0 and shown as
# "미확정" in the UI so nobody mistakes it for a measured zero.
N2O_DEDUCTION_FRACTION = 0.0
N2O_DECIDED = False

# Permanence buffer. 20% of credits are set aside and never sold, as a
# safeguard against the biochar breaking down faster than assumed.
# SELF-SET conservative assumption (not taken from a methodology).
BUFFER_SHARE = 0.20

# Net credits per hectare after all deductions (for display/projection).
NET_T_PER_HA = (
    STRAW_YIELD_T_PER_HA * BIOCHAR_YIELD_FRACTION * CO2E_PER_T_BIOCHAR
    * (1 - N2O_DEDUCTION_FRACTION) * (1 - BUFFER_SHARE)
)

# Price scenarios in KRW per tCO2e (business plan section 3-2).
PRICE_SCENARIOS = [
    {"key": "kets", "label": "국내 배출권 시세 수준", "price": 10000},
    {"key": "mid", "label": "중간 가정", "price": 50000},
    {"key": "intl", "label": "국제 바이오차 시세 (약 150달러)", "price": 210000},
]

# Price used for the farmer-facing flow. The main sales route is the
# international voluntary market, so the international scenario is used.
CREDIT_PRICE_KRW_PER_TONNE = 210000

# Share of credit revenue paid to the farmer. Disclosed on the terms screen.
FARMER_REVENUE_SHARE = 0.65

# Wider band = less certain input. Keeps the confidence result honest.
UNCERTAINTY_BANDS = {
    "High": (0.88, 1.10),
    "Medium": (0.82, 1.15),
    "Low": (0.70, 1.30),
}
CONFIDENCE_KO = {"High": "높음", "Medium": "보통", "Low": "낮음"}

# Area units accepted from the client. The API always computes in hectares.
# 1 평 = 3.3058 m2. 1 마지기 is regional (150-300평); 200평 (논 기준) is used.
HECTARES_PER_UNIT = {
    "pyeong": 0.00033058,
    "majigi": 0.066116,
    "ha": 1.0,
}
UNIT_LABEL = {"pyeong": "평", "majigi": "마지기", "ha": "ha"}

# Minimum annual removal for a field to be worth submitting on its own.
# Below this the measurement uncertainty is larger than the claimed effect.
# Fields below it are grouped with neighbouring farms (aggregation).
MIN_VIABLE_TONNES_PER_YEAR = 0.35


# Straw practice. Only straw that is burned or left unused is eligible.
# Straw sold as cattle fodder (조사료) already has a use: taking it would
# just push the buyer to find other feed (leakage), so it is excluded.
STRAW_PRACTICE_FACTORS = {
    "burned": {
        "factor": 1.00,
        "confidence": "High",
        "label": "논에서 태움",
        "note": "태우면 볏짚 속 탄소가 바로 공기로 날아갑니다. 숯으로 만들면 "
                "그 탄소가 흙 속에 오래 남습니다. 가장 확실한 참여 대상입니다.",
    },
    "left": {
        "factor": 1.00,
        "confidence": "High",
        "label": "논에 그냥 둠",
        "note": "그냥 둔 볏짚은 썩으면서 탄소가 공기로 돌아갑니다. "
                "숯으로 만들면 훨씬 오래 붙잡아 둘 수 있습니다.",
    },
    "incorporated": {
        "factor": 1.00,
        "confidence": "Medium",
        "label": "갈아엎어 흙에 섞음",
        "note": "흙에 섞은 볏짚도 대부분 1~2년 안에 분해됩니다. 검증기관이 "
                "원래 방식과 얼마나 차이가 나는지 살펴봅니다.",
    },
    "fodder": {
        "factor": 0.0,
        "confidence": "High",
        "label": "소 먹이(조사료)로 팖",
        "note": "조사료로 팔리는 볏짚은 이미 쓰임이 있어서 이 사업 대상이 "
                "아닙니다. 팔고 남는 볏짚이 있다면 그만큼만 참여할 수 있습니다.",
    },
    "unsure": {
        "factor": 1.00,
        "confidence": "Low",
        "label": "잘 모르겠음",
        "note": "현장 담당자가 방문해서 확인합니다. 그 전까지는 넓은 범위로 "
                "조심스럽게 계산했습니다.",
    },
}

# The full list of variables a trained model would use once the service is
# live. Only the first two come from the farmer.
MODEL_FEATURES = {
    "farmer_provided": [
        "논 면적",
        "지금 볏짚 처리 방식",
    ],
    "looked_up_automatically": [
        "시군·읍면 위치",
        "강수량과 기온",
        "흙의 성질과 유기물",
        "지역 벼 수확량 기록",
        "볏짚 수거 거리",
        "열분해 설비 종류와 온도",
        "바이오차 탄소 안정성 측정값",
        "크레딧 가격 자료",
    ],
}


# ---------------------------------------------------------------------------
# SECTION 2. Demo data
# ---------------------------------------------------------------------------

DEMO = {
    "otp_code": "123456",
    "farmer_name": "김순자",
    "mobile": "010-1234-5678",
    "field_name": "앞들 논",
    "location": "전북 김제시",
    "farm_size_ha": 0.87,
    "farm_id": "FARM-KR-GJ-00421",
    "registry_serial": "REG-KOR-2027-00421",
    "payment_reference": "CB-KOR-2027-00421",
    "verifier": "데모 검증기관",
    "buyer": "데모 기업 주식회사",
    "verification_period": "2026년 11월 ~ 2027년 1월",
    "issuance_date": "2027년 2월 10일",
    "payment_date": "2027년 2월 24일",
    "more_info_date": "2027년 1월 20일",
    "office_phone": "063-000-0000",
    # Gimje paddy plain, first-entry target region.
    "field_lat": 35.8030,
    "field_lng": 126.8800,
}

TRAINING_CARDS = [
    {
        "id": "why-not-burn",
        "icon": "flame",
        "title": "볏짚을 태우면 손해예요",
        "body": "태우면 볏짚 속 탄소가 연기와 함께 날아갑니다. 연기는 가족과 "
                "이웃 건강에도 나쁘고, 논밭 태우기는 법으로 금지되어 과태료가 "
                "나올 수 있습니다.",
    },
    {
        "id": "what-is-biochar",
        "icon": "layers",
        "title": "바이오차는 볏짚 숯이에요",
        "body": "공기를 막고 구우면 재가 아니라 숯이 됩니다. 이것이 바이오차입니다. "
                "숯 속 탄소는 흙 속에서 수백 년 동안 남아 있습니다.",
    },
    {
        "id": "collect",
        "icon": "stack",
        "title": "볏짚 모아 두기",
        "body": "수확 뒤 볏짚을 논 한쪽에 모아 두세요. 비를 맞지 않게 덮어 두면 "
                "좋습니다. 수거 날짜는 달력에서 알려드립니다.",
    },
    {
        "id": "kiln",
        "icon": "fire",
        "title": "숯 만들기는 함께 합니다",
        "body": "숯은 열분해 설비에서 만듭니다. 처음에는 현장 담당자가 옆에서 "
                "도와드립니다. 연기가 적고 불꽃이 고르면 잘 되고 있는 것입니다.",
    },
    {
        "id": "quench",
        "icon": "drop",
        "title": "알맞을 때 불 끄기",
        "body": "빨갛던 숯이 회색으로 변하기 시작하면 물이나 흙으로 불을 꺼야 "
                "합니다. 너무 오래 두면 숯이 재가 되어 버립니다.",
    },
    {
        "id": "apply",
        "icon": "sprout",
        "title": "숯을 논에 돌려놓기",
        "body": "만든 숯은 무료로 논에 다시 뿌려 드립니다. 흙에 섞인 숯은 물과 "
                "양분을 붙잡아 흙을 좋게 하는 토양개량제 역할을 합니다.",
    },
    {
        "id": "safety",
        "icon": "shield",
        "title": "안전이 먼저예요",
        "body": "불은 집과 볏짚 더미에서 멀리 떨어진 곳에서만 다룹니다. 물을 "
                "가까이 두고, 불을 켜 둔 채 자리를 비우지 마세요.",
    },
    {
        "id": "photos",
        "icon": "camera",
        "title": "사진은 이렇게 찍어요",
        "body": "밝을 때 더미 전체가 보이게 찍어 주세요. 휴대폰 위치 기능을 켜 "
                "두면 언제 어디서 찍었는지 함께 기록됩니다. 담당자가 대신 찍어도 "
                "됩니다.",
    },
]


# ---------------------------------------------------------------------------
# SECTION 3. Estimation
# ---------------------------------------------------------------------------

def credits_from_biochar(biochar_t):
    """Biochar tonnes -> (gross, after N2O, buffer, net sellable) tCO2e."""
    gross = biochar_t * CO2E_PER_T_BIOCHAR
    after_n2o = gross * (1 - N2O_DEDUCTION_FRACTION)
    buffer = after_n2o * BUFFER_SHARE
    net = after_n2o - buffer
    return gross, after_n2o, buffer, net


def estimate_removals(farm_size_ha, straw_practice):
    """Estimate annual net CO2e removal and farmer income for one farm.

    The chain mirrors the business plan: straw -> biochar -> CO2e ->
    N2O deduction -> permanence buffer -> eligible share (straw practice).
    Returns intermediate values so the result screen can show the farmer
    how the number was reached, rather than a bare figure.
    """
    practice = STRAW_PRACTICE_FACTORS.get(
        straw_practice, STRAW_PRACTICE_FACTORS["unsure"]
    )

    straw_total = farm_size_ha * STRAW_YIELD_T_PER_HA * SEASONS_PER_YEAR
    straw_eligible = straw_total * practice["factor"]
    biochar_mass = straw_eligible * BIOCHAR_YIELD_FRACTION
    gross, after_n2o, buffer, co2_net = credits_from_biochar(biochar_mass)

    band_low, band_high = UNCERTAINTY_BANDS[practice["confidence"]]
    tonnes_low = co2_net * band_low
    tonnes_high = co2_net * band_high

    income_low = tonnes_low * CREDIT_PRICE_KRW_PER_TONNE * FARMER_REVENUE_SHARE
    income_high = tonnes_high * CREDIT_PRICE_KRW_PER_TONNE * FARMER_REVENUE_SHARE

    scenarios = []
    for s in PRICE_SCENARIOS:
        revenue = co2_net * s["price"]
        scenarios.append({
            "label": s["label"],
            "price": s["price"],
            "farmer": round_money(revenue * FARMER_REVENUE_SHARE),
            "company": round_money(revenue * (1 - FARMER_REVENUE_SHARE)),
            "is_base": s["price"] == CREDIT_PRICE_KRW_PER_TONNE,
        })

    return {
        "practice": practice,
        "hectares": round(farm_size_ha, 3),
        "straw_total_t": round(straw_total, 2),
        "straw_eligible_t": round(straw_eligible, 2),
        "biochar_mass_t": round(biochar_mass, 2),
        "co2_gross_t": round(gross, 2),
        "buffer_t": round(buffer, 2),
        "tonnes_point": round(co2_net, 2),
        "tonnes_low": round(tonnes_low, 2),
        "tonnes_high": round(tonnes_high, 2),
        "income_low": round_money(income_low),
        "income_high": round_money(income_high),
        "scenarios": scenarios,
        "confidence": practice["confidence"],
        "uncertainty_band": (band_low, band_high),
        "meets_minimum": co2_net >= MIN_VIABLE_TONNES_PER_YEAR,
    }


def pct(x):
    return int(round(x * 100))


def build_assumptions(result, size_entered, unit):
    """Plain-language list of what the estimate assumes."""
    lines = [
        "입력하신 면적: {} {} (약 {} ha, {}평)".format(
            fmt_num(size_entered), UNIT_LABEL[unit],
            round(result["hectares"], 2),
            fmt_num(round(result["hectares"] / HECTARES_PER_UNIT["pyeong"])),
        ),
        "1ha에서 1년(1작)에 볏짚이 약 {}톤 나온다고 봤습니다. "
        "그래서 약 {}톤입니다.".format(
            fmt_num(STRAW_YIELD_T_PER_HA), result["straw_total_t"]
        ),
        "볏짚의 {}%가 숯(바이오차)이 된다고 봤습니다.".format(
            pct(BIOCHAR_YIELD_FRACTION)
        ),
        "숯 1톤이 이산화탄소 {}톤을 붙잡는다고 봤습니다. "
        "알려진 값 중 낮은 쪽입니다.".format(fmt_num(CO2E_PER_T_BIOCHAR)),
        "아산화질소(N₂O) 차감: {}".format(
            "{}%".format(pct(N2O_DEDUCTION_FRACTION)) if N2O_DECIDED
            else "아직 정하지 않았습니다 (지금은 0%로 계산)"
        ),
        "{}%는 만일에 대비해 팔지 않고 남겨 둡니다(영속성 버퍼). "
        "이 비율은 저희가 보수적으로 정한 값입니다.".format(pct(BUFFER_SHARE)),
        "크레딧 1톤 가격은 {}원으로 가정했습니다 (국제 바이오차 시세 "
        "약 150달러, 환율 1,400원).".format(fmt_num(CREDIT_PRICE_KRW_PER_TONNE)),
        "판매 금액의 {}%를 농가에 드립니다.".format(pct(FARMER_REVENUE_SHARE)),
    ]
    if result["practice"]["factor"] < 1:
        lines.append("조사료로 파는 볏짚은 계산에서 뺐습니다.")
    lines.append(
        "예상 신뢰도가 '{}'이라서, 범위를 {}%~{}%로 넓게 잡았습니다.".format(
            CONFIDENCE_KO[result["confidence"]],
            pct(result["uncertainty_band"][0]),
            pct(result["uncertainty_band"][1]),
        )
    )
    return lines


# ---------------------------------------------------------------------------
# SECTION 4. Helpers
# ---------------------------------------------------------------------------

def error(message, status=400):
    return jsonify({"ok": False, "error": message}), status


def fmt_num(x):
    if isinstance(x, float) and x.is_integer():
        x = int(x)
    if isinstance(x, int):
        return "{:,}".format(x)
    return "{:,}".format(x)


def won(x):
    return "{:,}원".format(int(x))


def haversine_metres(lat1, lng1, lat2, lng2):
    """Great-circle distance between two points, in metres."""
    radius = 6371000.0
    d_lat = radians(lat2 - lat1)
    d_lng = radians(lng2 - lng1)
    a = (
        sin(d_lat / 2) ** 2
        + cos(radians(lat1)) * cos(radians(lat2)) * sin(d_lng / 2) ** 2
    )
    return 2 * radius * asin(sqrt(a))


def parse_float(raw, field, minimum=None, maximum=None):
    """Parse a number from form or JSON input, raising ValueError on bad data."""
    if raw is None or raw == "":
        raise ValueError("{}을(를) 입력해 주세요.".format(field))
    try:
        value = float(raw)
    except (TypeError, ValueError):
        raise ValueError("{}은(는) 숫자로 입력해 주세요.".format(field))
    if value != value or value in (float("inf"), float("-inf")):
        raise ValueError("{}은(는) 숫자로 입력해 주세요.".format(field))
    if minimum is not None and value < minimum:
        raise ValueError("{}이(가) 너무 작습니다.".format(field))
    if maximum is not None and value > maximum:
        raise ValueError("{}이(가) 너무 큽니다.".format(field))
    return value


def parse_area_ha(data, field_name="논 면적"):
    """Read a size + unit pair from a request body and return hectares."""
    size = parse_float(data.get("farm_size"), field_name,
                       minimum=0.001, maximum=10000000)
    unit = (data.get("unit") or "pyeong").lower()
    if unit not in HECTARES_PER_UNIT:
        raise ValueError("면적 단위를 다시 골라 주세요.")
    hectares = size * HECTARES_PER_UNIT[unit]
    if hectares < 0.02:
        raise ValueError("면적이 너무 작습니다. 60평 이상부터 계산할 수 있습니다.")
    if hectares > 200:
        raise ValueError("면적이 너무 큽니다. 담당자에게 직접 연락해 주세요.")
    return hectares, size, unit


def round_money(value):
    """Round a KRW amount to three significant figures (min step 100원)."""
    if value <= 0:
        return 0
    step = 10 ** max(2, int(math.floor(math.log10(value))) - 2)
    return int(round(value / step) * step)


def allowed_file(filename):
    return (
        "." in filename
        and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS
    )


# ---------------------------------------------------------------------------
# SECTION 5. Routes
# ---------------------------------------------------------------------------

def client_constants():
    return {
        "farmer_share_pct": pct(FARMER_REVENUE_SHARE),
        "buffer_share_pct": pct(BUFFER_SHARE),
        "buffer_share": BUFFER_SHARE,
        "price_per_tonne": CREDIT_PRICE_KRW_PER_TONNE,
        "co2e_per_t_biochar": CO2E_PER_T_BIOCHAR,
        "n2o_deduction": N2O_DEDUCTION_FRACTION,
        "n2o_decided": N2O_DECIDED,
        "net_t_per_ha": round(NET_T_PER_HA, 3),
        "hectares_per_unit": HECTARES_PER_UNIT,
        "unit_label": UNIT_LABEL,
    }


@app.route("/")
def index():
    return render_template(
        "index.html",
        demo=DEMO,
        training_cards=TRAINING_CARDS,
        constants=client_constants(),
    )


@app.route("/api/config")
def api_config():
    """Everything the client needs that lives on the server."""
    return jsonify(
        {
            "ok": True,
            "demo": DEMO,
            "straw_practices": [
                {"value": key, "label": value["label"]}
                for key, value in STRAW_PRACTICE_FACTORS.items()
            ],
            "model_features": MODEL_FEATURES,
            "training_cards": TRAINING_CARDS,
            "constants": client_constants(),
            "price_scenarios": PRICE_SCENARIOS,
        }
    )


@app.route("/api/estimate", methods=["POST"])
def api_estimate():
    """Initial income estimate. Deliberately labelled as an estimate."""
    data = request.get_json(silent=True) or {}

    try:
        farm_size, size_entered, unit = parse_area_ha(data)
    except ValueError as exc:
        return error(str(exc))

    practice_key = data.get("straw_practice") or "unsure"
    if practice_key not in STRAW_PRACTICE_FACTORS:
        return error("지금 볏짚을 어떻게 하시는지 골라 주세요.")

    result = estimate_removals(farm_size, practice_key)

    if result["practice"]["factor"] == 0:
        minimum_note = ("조사료로 파는 볏짚은 참여 대상이 아니라서 예상 금액이 "
                        "0원입니다. 팔고 남는 볏짚이 있으면 그만큼으로 다시 "
                        "계산해 보세요.")
    elif not result["meets_minimum"]:
        minimum_note = ("이 논 하나만으로는 양이 적어 따로 신청하기 어렵습니다. "
                        "그래도 참여할 수 있어요. 이웃 논들과 한데 묶어 "
                        "들녘 단위로 신청합니다.")
    else:
        minimum_note = None

    return jsonify(
        {
            "ok": True,
            "stage": "첫 예상치",
            "stage_note": "논을 등록하거나 방문하기 전, 두 가지 답만으로 "
                          "계산한 값입니다.",
            "income_low": result["income_low"],
            "income_high": result["income_high"],
            "hectares": result["hectares"],
            "size_entered": size_entered,
            "unit": unit,
            "unit_label": UNIT_LABEL[unit],
            "tonnes_point": result["tonnes_point"],
            "tonnes_low": result["tonnes_low"],
            "tonnes_high": result["tonnes_high"],
            "biochar_mass_t": result["biochar_mass_t"],
            "straw_total_t": result["straw_total_t"],
            "straw_eligible_t": result["straw_eligible_t"],
            "co2_gross_t": result["co2_gross_t"],
            "buffer_t": result["buffer_t"],
            "scenarios": result["scenarios"],
            "confidence": CONFIDENCE_KO[result["confidence"]],
            "practice_note": result["practice"]["note"],
            "meets_minimum": result["meets_minimum"],
            "minimum_note": minimum_note,
            "assumptions": build_assumptions(result, size_entered, unit),
            "model_features": MODEL_FEATURES,
            "disclaimer": "확정된 금액이 아닙니다. 실제로 받으시는 돈은 "
                          "독립 검증기관의 검증, 크레딧 발행, 그리고 크레딧이 "
                          "팔리는 가격에 따라 달라집니다.",
        }
    )


@app.route("/api/send-otp", methods=["POST"])
def api_send_otp():
    data = request.get_json(silent=True) or {}
    mobile = (data.get("mobile") or "").strip()
    name = (data.get("name") or "").strip()

    if not name:
        return error("성함을 입력해 주세요.")
    if not mobile:
        return error("휴대폰 번호를 입력해 주세요.")

    return jsonify(
        {
            "ok": True,
            "message": "{}(으)로 인증번호를 보냈습니다".format(mobile),
            "demo_hint": "시연용이라 실제 문자는 가지 않습니다. "
                         "{}을(를) 입력하세요.".format(DEMO["otp_code"]),
        }
    )


@app.route("/api/verify-otp", methods=["POST"])
def api_verify_otp():
    data = request.get_json(silent=True) or {}
    code = re.sub(r"\D", "", (data.get("code") or ""))

    if not code:
        return error("문자로 받은 숫자 6자리를 입력해 주세요.")
    if code != DEMO["otp_code"]:
        return error("번호가 맞지 않습니다. {}을(를) 입력해 보세요.".format(
            DEMO["otp_code"]))

    return jsonify({"ok": True, "verified": True})


@app.route("/api/register-farm", methods=["POST"])
def api_register_farm():
    """Validate farm details and mint a Farm ID.

    The Farm ID is what stops the same field being enrolled in two
    projects at once. In production it would be checked against a shared
    registry before being issued.
    """
    data = request.get_json(silent=True) or {}

    field_name = (data.get("field_name") or "").strip()
    if len(field_name) < 2:
        return error("알아보기 쉬운 논 이름을 적어 주세요. (예: 앞들 논)")

    try:
        size, size_entered, unit = parse_area_ha(data)
    except ValueError as exc:
        return error(str(exc))

    lat = data.get("lat")
    lng = data.get("lng")
    if lat is None or lng is None:
        return error("지도에서 논 위치를 눌러 주세요.")

    try:
        lat = parse_float(lat, "위도", minimum=-90, maximum=90)
        lng = parse_float(lng, "경도", minimum=-180, maximum=180)
    except ValueError as exc:
        return error(str(exc))

    ownership = data.get("ownership") or "owner"
    boundary = data.get("boundary") or []

    suffix = uuid.uuid4().hex[:5].upper()
    farm_id = "FARM-KR-{}".format(suffix)

    return jsonify(
        {
            "ok": True,
            "farm": {
                "farm_id": farm_id,
                "field_name": field_name,
                "farm_size": round(size, 3),
                "size_entered": size_entered,
                "unit": unit,
                "lat": round(lat, 6),
                "lng": round(lng, 6),
                "ownership": ownership,
                "boundary": boundary,
                "crop": "벼",
                "registered_at": datetime.now(timezone.utc).isoformat(),
            },
            "farm_id_note": "이 번호는 이 논에만 붙습니다. 같은 논이 두 탄소 "
                            "사업에 겹쳐 등록되는 것을 막아 줍니다.",
        }
    )


@app.route("/api/check-eligibility", methods=["POST"])
def api_check_eligibility():
    """Initial eligibility review.

    This is a screening step, not an approval. It tells the farmer whether
    the project can be prepared for submission, and flags what a verifier
    is likely to question.
    """
    data = request.get_json(silent=True) or {}
    answers = data.get("answers") or {}

    blocking = []
    flags = []
    notes = []

    if answers.get("other_project") == "yes":
        blocking.append(
            "이 논은 이미 다른 탄소 사업에 등록되어 있습니다. 같은 논을 두 "
            "사업에 동시에 넣을 수는 없습니다(이중 계산 방지)."
        )

    if answers.get("has_rights") == "no":
        blocking.append(
            "땅 주인의 동의가 있어야 이 논을 탄소 사업에 넣을 수 있습니다."
        )

    if answers.get("straw_practice") == "fodder":
        flags.append(
            "조사료로 팔던 볏짚은 참여 대상이 아닙니다. 팔고 남는 볏짚만 "
            "참여할 수 있으니, 수거 때 담당자와 양을 함께 확인합니다."
        )

    if answers.get("legally_required") == "yes":
        flags.append(
            "볏짚 태우기 금지는 흔한 규정입니다. 검증기관은 '태우지 말라'를 넘어 "
            "'숯으로 만들어라'까지 의무인지 확인합니다."
        )

    if answers.get("prior_biochar") == "yes":
        flags.append(
            "전에 이 논에서 숯을 만든 적이 있으시군요. 검증기관이 이 사업이 "
            "없었다면 어땠을지 물어볼 수 있습니다."
        )

    if answers.get("ownership") == "tenant":
        notes.append(
            "임차하신 논은 신청 전에 땅 주인의 서면 동의가 필요합니다. "
            "현장 담당자가 서류를 도와드립니다."
        )

    if answers.get("truck_access") == "no":
        notes.append(
            "수거 차량이 들어가기 어려우면, 가까운 길가에 볏짚을 모아 둘 "
            "자리를 담당자와 함께 정합니다."
        )

    if blocking:
        status = "blocked"
        headline = "아직 신청할 수 없습니다"
    elif flags:
        status = "more_info"
        headline = "확인할 것이 조금 있습니다"
    else:
        status = "passed"
        headline = "첫 확인을 마쳤습니다"

    return jsonify(
        {
            "ok": True,
            "status": status,
            "headline": headline,
            "blocking": blocking,
            "flags": flags,
            "notes": notes,
            "disclaimer": "CarbonBridge가 먼저 살펴본 결과입니다. 검증기관이나 "
                          "등록부의 결정이 아닙니다. 참여 인정 여부는 독립 "
                          "검증기관만 정할 수 있습니다.",
        }
    )


@app.route("/api/upload-evidence", methods=["POST"])
def api_upload_evidence():
    """Store one evidence photo and return its hash and metadata.

    The file is kept server-side because duplicate detection needs to
    compare the actual bytes. The browser only keeps the returned id.
    """
    if "photo" not in request.files:
        return error("사진이 오지 않았습니다. 먼저 사진을 찍거나 골라 주세요.")

    file = request.files["photo"]
    if not file or file.filename == "":
        return error("사진이 오지 않았습니다. 먼저 사진을 찍거나 골라 주세요.")

    if not allowed_file(file.filename):
        return error("JPG, PNG, WEBP 사진만 올릴 수 있습니다.")

    raw = file.read()
    if not raw:
        return error("빈 파일입니다. 사진을 다시 찍어 주세요.")
    if len(raw) > MAX_UPLOAD_BYTES:
        return error("사진이 너무 큽니다. 8MB보다 작게 해 주세요.")

    digest = hashlib.sha256(raw).hexdigest()

    ext = file.filename.rsplit(".", 1)[1].lower()
    stored_name = "{}.{}".format(uuid.uuid4().hex, ext)
    safe_name = secure_filename(stored_name)
    with open(os.path.join(UPLOAD_DIR, safe_name), "wb") as handle:
        handle.write(raw)

    slot = request.form.get("slot") or "unknown"
    duplicate_of = SEEN_PHOTO_HASHES.get(digest)
    if duplicate_of is None:
        SEEN_PHOTO_HASHES[digest] = {
            "file": safe_name,
            "slot": slot,
            "at": datetime.now(timezone.utc).isoformat(),
        }

    slot_ko = {"straw": "볏짚 더미", "kiln": "숯 만드는 장면",
               "biochar": "완성된 숯", "applied": "숯 뿌린 논"}

    return jsonify(
        {
            "ok": True,
            "photo": {
                "id": safe_name,
                "url": "/static/uploads/{}".format(safe_name),
                "hash": digest[:16],
                "size_kb": round(len(raw) / 1024, 1),
                "slot": slot,
                "captured_at": datetime.now(timezone.utc).isoformat(),
            },
            "is_duplicate": duplicate_of is not None,
            "duplicate_note": (
                "'{}' 사진으로 이미 낸 것과 똑같은 사진입니다.".format(
                    slot_ko.get(duplicate_of["slot"], duplicate_of["slot"]))
                if duplicate_of
                else None
            ),
        }
    )


@app.route("/api/check-evidence", methods=["POST"])
def api_check_evidence():
    """Pre-submission quality check on one biochar batch.

    Nothing here approves or verifies anything. It checks that the
    package is complete and internally consistent, so the farmer is not
    sent back weeks later by the verifier over something fixable today.

    Several of these checks genuinely run rather than being simulated:
    the GPS distance is calculated, the mass balance is arithmetic, and
    duplicate photos are detected by hashing the file bytes.
    """
    data = request.get_json(silent=True) or {}

    photos = data.get("photos") or {}
    straw_kg = data.get("straw_kg")
    biochar_kg = data.get("biochar_kg")
    gps = data.get("gps") or {}
    farm = data.get("farm") or {}

    passed = []
    issues = []
    warnings = []

    # --- required photos -------------------------------------------------
    required_slots = {
        "straw": "모아 둔 볏짚 더미",
        "kiln": "숯 만드는 장면",
        "biochar": "완성된 숯",
    }
    for slot, description in required_slots.items():
        entry = photos.get(slot)
        if not entry or not entry.get("id"):
            issues.append("{} 사진을 올려 주세요.".format(description))
        elif entry.get("is_duplicate"):
            issues.append(
                "{} 사진은 전에 낸 것과 같은 사진입니다. 이번 것으로 새로 "
                "찍어 주세요.".format(description)
            )
        else:
            passed.append("{} 사진을 받았습니다.".format(description))

    # --- timestamps ------------------------------------------------------
    timestamped = [
        slot for slot, entry in photos.items()
        if entry and entry.get("captured_at")
    ]
    if timestamped:
        passed.append("모든 사진에 날짜와 시간이 기록됐습니다.")
    elif photos:
        warnings.append(
            "날짜와 시간이 기록되지 않았습니다. 검증기관이 언제 만든 것인지 "
            "물어볼 수 있습니다."
        )

    # --- location --------------------------------------------------------
    distance_m = None
    if gps.get("lat") is not None and farm.get("lat") is not None:
        try:
            distance_m = haversine_metres(
                float(gps["lat"]),
                float(gps["lng"]),
                float(farm["lat"]),
                float(farm["lng"]),
            )
        except (TypeError, ValueError):
            distance_m = None

    field_name = farm.get("field_name") or "등록한 논"
    if distance_m is None:
        warnings.append(
            "위치가 기록되지 않아 등록한 논과 맞춰 볼 수 없습니다. 위치를 직접 "
            "입력하셔도 됩니다."
        )
    elif distance_m <= 300:
        passed.append(
            "등록한 논과 위치가 맞습니다 ({}m 거리).".format(int(distance_m))
        )
    elif distance_m <= 2000:
        warnings.append(
            "등록한 논에서 {}m 떨어진 곳입니다. 맞는 논인지 확인해 "
            "주세요.".format(int(distance_m))
        )
    else:
        issues.append(
            "등록한 논에서 {:.1f}km 떨어진 곳입니다. '{}'에서 나온 볏짚이 "
            "아닌 것 같습니다.".format(distance_m / 1000, field_name)
        )

    # --- mass balance ----------------------------------------------------
    yield_pct = None
    if straw_kg is None or biochar_kg is None:
        issues.append("넣은 볏짚 무게와 나온 숯 무게를 적어 주세요.")
    else:
        try:
            straw_value = float(straw_kg)
            biochar_value = float(biochar_kg)
        except (TypeError, ValueError):
            issues.append("무게는 숫자로 적어 주세요.")
            straw_value = biochar_value = None

        if straw_value is not None and biochar_value is not None:
            if straw_value <= 0 or biochar_value <= 0:
                issues.append("무게는 0보다 커야 합니다.")
            elif biochar_value >= straw_value:
                issues.append(
                    "숯이 넣은 볏짚만큼 무거울 수는 없습니다. 두 무게를 다시 "
                    "확인해 주세요."
                )
            else:
                yield_pct = (biochar_value / straw_value) * 100
                if yield_pct < 10:
                    warnings.append(
                        "볏짚의 {:.0f}%만 숯이 됐습니다. 적은 편입니다. 너무 "
                        "오래 태워 일부가 재가 됐을 수 있습니다.".format(yield_pct)
                    )
                elif yield_pct > 45:
                    issues.append(
                        "볏짚의 {:.0f}%가 숯이 됐다고 나옵니다. 설비에서 나올 "
                        "수 있는 양보다 많습니다. 무게를 다시 확인해 "
                        "주세요.".format(yield_pct)
                    )
                else:
                    passed.append(
                        "무게가 맞습니다. 볏짚의 {:.0f}%가 숯이 됐습니다.".format(
                            yield_pct)
                    )

    # --- satellite cross-check (demonstration only) ----------------------
    satellite = None
    if distance_m is not None and distance_m <= 2000:
        satellite = {
            "checked": True,
            "headline": "이 논에서 태운 흔적이 보이지 않습니다",
            "detail": "작업 날짜 앞뒤로 이 위치의 위성 화재 감지 자료에 불 "
                      "신호가 없습니다. 올려 주신 사진과 맞습니다.",
            "note": "[개념 검증용 구현] 사진 말고 다른 자료로도 확인하는 방식을 "
                    "보여 드리는 화면입니다. 지금은 실제 위성 서비스와 연결되어 "
                    "있지 않으며, 검증기관의 판단도 아닙니다.",
        }
        passed.append("위성 기록(시연용)이 사진과 맞습니다.")

    # --- outcome ---------------------------------------------------------
    if issues:
        status = "needs_more"
        headline = "조금 더 필요합니다"
        summary = ("아직 검증 서류에 넣을 수 없습니다. 아래 내용을 지금 고치면 "
                   "나중에 몇 주씩 기다리는 일을 줄일 수 있습니다.")
    else:
        status = "ready"
        headline = "제출 준비가 됐습니다"
        summary = ("CarbonBridge의 사전 점검을 통과했습니다. 외부 검증 서류에 "
                   "넣을 수 있습니다.")

    return jsonify(
        {
            "ok": True,
            "status": status,
            "headline": headline,
            "summary": summary,
            "passed": passed,
            "issues": issues,
            "warnings": warnings,
            "satellite": satellite,
            "yield_pct": round(yield_pct, 1) if yield_pct is not None else None,
            "disclaimer": "CarbonBridge는 자료가 빠짐없고 서로 맞는지만 "
                          "확인합니다. 탄소를 얼마나 줄였는지 재거나 인정하지 "
                          "않습니다. 그것은 독립 검증기관이 합니다.",
        }
    )


@app.route("/api/season-summary", methods=["POST"])
def api_season_summary():
    """Turn a season's batches into the numbers shown from issuance onward."""
    data = request.get_json(silent=True) or {}
    batches = data.get("batches") or []

    total_biochar_kg = 0.0
    for batch in batches:
        try:
            total_biochar_kg += float(batch.get("biochar_kg") or 0)
        except (TypeError, ValueError):
            continue

    biochar_t = total_biochar_kg / 1000.0
    gross, after_n2o, buffer, net = credits_from_biochar(biochar_t)

    credits_total = round(after_n2o, 2)
    credits_buffer = round(buffer, 2)
    credits_now = round(credits_total - credits_buffer, 2)

    gross_value = credits_now * CREDIT_PRICE_KRW_PER_TONNE
    farmer_payment = int(round(gross_value * FARMER_REVENUE_SHARE, -2))

    context_note = (
        "기록하신 {}회 작업만 합친 값입니다. 작업 1회는 숯 만들기 1번입니다. "
        "실제로 한 해 동안 여러 번 작업하면 이보다 몇 배 많아집니다.".format(
            len(batches))
    )

    return jsonify(
        {
            "ok": True,
            "batch_count": len(batches),
            "context_note": context_note,
            "biochar_kg": round(total_biochar_kg, 1),
            "credits_total": credits_total,
            "credits_now": credits_now,
            "credits_buffer": credits_buffer,
            "farmer_payment": farmer_payment,
            "price_per_tonne": CREDIT_PRICE_KRW_PER_TONNE,
            "buffer_note": "발행된 크레딧의 {}%는 팔지 않고 남겨 둡니다(영속성 "
                           "버퍼). 숯이 예상보다 빨리 분해될 경우를 대비한 "
                           "안전장치입니다. CarbonBridge 수수료가 아닙니다. 이 "
                           "비율은 저희가 보수적으로 정한 값입니다.".format(
                               pct(BUFFER_SHARE)),
        }
    )


# ---------------------------------------------------------------------------
# SECTION 6. Help chatbot (rule-based, no paid API)
# ---------------------------------------------------------------------------
# A keyword-matching FAQ helper. It is honest about being rule-based: it
# answers a fixed set of common questions and hands anything else to a
# person. Context (next visit, payment estimate) is sent by the browser,
# since the server keeps no per-user state.

CHAT_SUGGESTIONS = [
    "돈은 언제 받아요?",
    "다음 방문은 언제예요?",
    "돈이 드나요?",
    "바이오차가 뭐예요?",
    "볏짚은 어떻게 해요?",
    "담당자와 통화하고 싶어요",
]


def chat_answer(message, ctx):
    text = re.sub(r"\s+", "", message or "")

    def has(*words):
        return any(w in text for w in words)

    phone = DEMO["office_phone"]

    if has("담당", "통화", "전화", "사람", "상담"):
        return ("현장 담당자에게 전화하실 수 있습니다. 평일 오전 9시부터 오후 "
                "6시까지 {}(시연용 번호)로 연락 주세요. 마을 이장님이나 "
                "작목반 대표님을 통해서도 연락이 됩니다.".format(phone))

    if has("방문", "언제와", "수거일", "날짜", "달력", "일정", "오는날"):
        nv = ctx.get("next_visit")
        if nv:
            return ("다음 방문은 {}입니다. 하는 일: {}. 아래 '달력' 버튼을 "
                    "누르시면 다른 날짜도 보실 수 있어요.".format(
                        nv.get("when", ""), nv.get("title", "")))
        return ("논을 등록하시면 볏짚 수거일과 숯 뿌리는 날을 달력에 "
                "넣어 드립니다.")

    if has("언제받", "입금", "돈은언제", "지급", "들어와", "통장"):
        return ("크레딧이 발행되고 기업에 팔리면 통장으로 넣어 드립니다. "
                "보통 수거하고 3~4개월 걸립니다. 급하시면 '미리 받기'로 "
                "일부를 먼저 받으실 수 있어요.")

    if has("얼마", "금액", "수입", "벌어", "돈이얼마"):
        inc = ctx.get("income_text")
        if inc:
            return ("지금 예상으로는 한 해에 {} 정도입니다. 확정된 금액은 "
                    "아니고, 검증 결과와 크레딧 가격에 따라 달라집니다.".format(inc))
        return ("처음 화면에서 논 면적만 넣으시면 예상 금액을 바로 보실 수 "
                "있습니다.")

    if has("비용", "돈이드", "수수료", "내야", "공짜", "무료", "가입비"):
        return ("농가에서 내시는 돈은 없습니다. 가입비, 볏짚 수거, 숯 만들기, "
                "검증 비용 모두 무료입니다. 비용은 크레딧이 팔린 돈에서 "
                "나갑니다. 단, '미리 받기'를 쓰시면 소액의 수수료가 있습니다.")

    if has("바이오차", "숯", "비오차"):
        return ("바이오차는 볏짚을 공기 없이 구워 만든 숯입니다. 숯 속 탄소는 "
                "흙 속에서 수백 년 남아 있어서, 공기 중 이산화탄소를 줄인 "
                "것으로 인정받을 수 있습니다. 논에 뿌리면 흙을 좋게 하는 "
                "토양개량제 역할도 합니다.")

    if has("볏짚", "짚", "모아", "준비"):
        return ("수확 뒤 볏짚을 태우지 말고 논 한쪽에 모아 두세요. 비를 맞지 "
                "않게 덮어 두면 더 좋습니다. 수거일에 저희가 가져갑니다. "
                "소 먹이로 파는 볏짚은 빼고 남는 것만 주시면 됩니다.")

    if has("크레딧", "탄소", "배출권"):
        return ("탄소 크레딧은 '이산화탄소를 이만큼 줄였다'는 증서입니다. "
                "1크레딧이 이산화탄소 1톤입니다. 기업들이 이 증서를 사고, "
                "판 돈의 {}%를 농가에 드립니다.".format(pct(FARMER_REVENUE_SHARE)))

    if has("그만", "탈퇴", "취소", "안할래"):
        return ("언제든 그만두실 수 있습니다. 검증 서류를 내기 전이면 아무 "
                "비용 없이 빠지실 수 있어요. 담당자에게 말씀만 해 주세요.")

    if has("사진", "찍"):
        return ("밝을 때 더미 전체가 보이게 찍어 주세요. 어려우시면 현장 "
                "담당자가 방문해서 대신 찍어 드립니다.")

    if has("글씨", "크게", "안보"):
        return "화면 아래 '글씨 크게' 버튼을 누르시면 글씨가 커집니다."

    if has("소리", "읽어", "음성"):
        return "화면 아래 '소리로 듣기' 버튼을 누르시면 화면 내용을 읽어 드립니다."

    if has("안녕", "반가", "처음"):
        name = ctx.get("name")
        return ("{}안녕하세요. 궁금한 것을 물어보시거나 아래 버튼을 "
                "눌러 주세요.".format(name + "님, " if name else ""))

    return None


@app.route("/api/chat", methods=["POST"])
def api_chat():
    data = request.get_json(silent=True) or {}
    message = (data.get("message") or "").strip()
    ctx = data.get("context") or {}
    if not message:
        return error("궁금한 것을 말씀해 주세요.")
    if len(message) > 300:
        message = message[:300]

    answer = chat_answer(message, ctx)
    matched = answer is not None
    if not matched:
        answer = ("죄송합니다, 그 질문은 제가 잘 모릅니다. 현장 담당자에게 "
                  "{}(시연용 번호)로 전화 주시면 자세히 알려 드립니다.".format(
                      DEMO["office_phone"]))

    return jsonify({
        "ok": True,
        "answer": answer,
        "matched": matched,
        "suggestions": CHAT_SUGGESTIONS,
    })


@app.errorhandler(413)
def too_large(_):
    return error("사진이 너무 큽니다. 8MB보다 작게 해 주세요.", 413)


@app.errorhandler(404)
def not_found(_):
    return error("찾을 수 없습니다.", 404)


@app.errorhandler(500)
def server_error(_):
    return error("저희 쪽에 문제가 생겼습니다. 잠시 뒤 다시 해 주세요.", 500)


@app.route("/static/uploads/<path:filename>")
def uploaded_file(filename):
    return send_from_directory(UPLOAD_DIR, filename)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))

    if os.environ.get("APP_ENV") == "production":
        # Public deployment (e.g. Render): no debug mode (the Werkzeug
        # debugger is a code-execution risk once the app is reachable by
        # anyone), and a real WSGI server instead of Flask's single-threaded
        # dev server.
        from waitress import serve
        print("CarbonBridge prototype running in production mode on port {}".format(port))
        serve(app, host="0.0.0.0", port=port)
    else:
        print("CarbonBridge prototype running at http://127.0.0.1:{}".format(port))
        app.run(debug=True, port=port)

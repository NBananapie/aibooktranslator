#!/usr/bin/env bash
# 一键幂等初始化 Bookreader 私有学术文献工作台所需的 Google Cloud 资源与 GitHub OIDC 权限
set -euo pipefail

PROJECT_ID="${1:?用法: ./scripts/bootstrap-gcp.sh <GCP_PROJECT_ID> [REGION] [GITHUB_REPO]}"
REGION="${2:-us-central1}"
GITHUB_REPO="${3:-NBananapie/aibooktranslator}"
BUCKET_NAME="${PROJECT_ID}-bookreader-pdfs"

echo "==> [1/7] 切换目标 GCP 项目: ${PROJECT_ID} (区域: ${REGION})"
gcloud config set project "${PROJECT_ID}"

echo "==> [2/7] 启用所需 Google Cloud API"
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  firestore.googleapis.com \
  storage.googleapis.com \
  secretmanager.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  aiplatform.googleapis.com

PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"

echo "==> [3/7] 创建 Artifact Registry Docker 仓库"
if ! gcloud artifacts repositories describe bookreader --location="${REGION}" >/dev/null 2>&1; then
  gcloud artifacts repositories create bookreader \
    --repository-format=docker \
    --location="${REGION}" \
    --description="Bookreader container images"
fi

echo "==> [4/7] 创建私有 GCS 存储桶、Firestore 数据库与 Secret Manager 密钥槽位"
if ! gcloud storage buckets describe "gs://${BUCKET_NAME}" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://${BUCKET_NAME}" \
    --location="${REGION}" \
    --uniform-bucket-level-access \
    --public-access-prevention
fi

if [[ -z "$(gcloud firestore databases list --format='value(name)')" ]]; then
  gcloud firestore databases create --location="${REGION}" --type=firestore-native
fi

if ! gcloud secrets describe GEMINI_API_KEY >/dev/null 2>&1; then
  gcloud secrets create GEMINI_API_KEY --replication-policy="automatic"
  printf '%s' 'UNSET_PLACEHOLDER' | gcloud secrets versions add GEMINI_API_KEY --data-file=- >/dev/null
  echo "    已创建 GEMINI_API_KEY 槽位，请执行: printf '%s' '你的Key' | gcloud secrets versions add GEMINI_API_KEY --data-file=-"
fi

echo "==> [5/7] 配置最小权限服务账号"
RUNNER_SA="bookreader-runner@${PROJECT_ID}.iam.gserviceaccount.com"
if ! gcloud iam service-accounts describe "${RUNNER_SA}" >/dev/null 2>&1; then
  gcloud iam service-accounts create bookreader-runner --display-name="Bookreader Cloud Run Runtime SA"
fi

for ROLE in roles/datastore.user roles/secretmanager.secretAccessor roles/aiplatform.user; do
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${RUNNER_SA}" \
    --role="${ROLE}" --quiet >/dev/null
done
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET_NAME}" \
  --member="serviceAccount:${RUNNER_SA}" \
  --role="roles/storage.objectAdmin" --quiet >/dev/null

DEPLOY_SA="github-deployer@${PROJECT_ID}.iam.gserviceaccount.com"
if ! gcloud iam service-accounts describe "${DEPLOY_SA}" >/dev/null 2>&1; then
  gcloud iam service-accounts create github-deployer --display-name="GitHub Actions OIDC Deployer SA"
fi

for ROLE in roles/run.admin roles/artifactregistry.writer; do
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${DEPLOY_SA}" \
    --role="${ROLE}" --quiet >/dev/null
done
gcloud iam service-accounts add-iam-policy-binding "${RUNNER_SA}" \
  --member="serviceAccount:${DEPLOY_SA}" \
  --role="roles/iam.serviceAccountUser" --quiet >/dev/null

echo "==> [6/7] 配置 GitHub OIDC Workload Identity Federation"
POOL_ID="github-actions-pool"
PROVIDER_ID="github-oidc"

if ! gcloud iam workload-identity-pools describe "${POOL_ID}" --location="global" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create "${POOL_ID}" \
    --location="global" \
    --display-name="GitHub Actions Pool"
fi

if ! gcloud iam workload-identity-pools providers describe "${PROVIDER_ID}" \
  --workload-identity-pool="${POOL_ID}" --location="global" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers create-oidc "${PROVIDER_ID}" \
    --location="global" \
    --workload-identity-pool="${POOL_ID}" \
    --display-name="GitHub OIDC Provider" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
    --attribute-condition="assertion.repository == '${GITHUB_REPO}'"
fi

gcloud iam service-accounts add-iam-policy-binding "${DEPLOY_SA}" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/attribute.repository/${GITHUB_REPO}" \
  --quiet >/dev/null

WIF_PROVIDER="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/providers/${PROVIDER_ID}"

echo ""
echo "==> [7/7] 初始化完成。请在 GitHub Repository Variables 中填入:"
echo "GCP_PROJECT_ID=${PROJECT_ID}"
echo "GCP_REGION=${REGION}"
echo "GCP_LOCATION=${REGION}"
echo "GCS_BUCKET_NAME=${BUCKET_NAME}"
echo "GCP_WIF_PROVIDER=${WIF_PROVIDER}"
echo "GCP_DEPLOY_SA=${DEPLOY_SA}"
echo "GCP_RUNNER_SA=${RUNNER_SA}"
echo "CF_ACCESS_TEAM_DOMAIN=<你的团队名>.cloudflareaccess.com"
echo "CF_ACCESS_AUD=<Cloudflare Zero Trust Access 应用 AUD 标签>"
echo "ALLOWED_USER_EMAILS=<你的登录白名单邮箱>"

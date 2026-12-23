<#
.SYNOPSIS
  一键幂等初始化 Bookreader 私有学术文献工作台所需的 Google Cloud 基础设施与 GitHub OIDC 无密钥部署权限。

.EXAMPLE
  .\scripts\bootstrap-gcp.ps1 -ProjectId "your-gcp-project-id" -GithubRepo "NBananapie/aibooktranslator"
#>

param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectId,

  [string]$Region = "us-central1",

  [string]$GithubRepo = "NBananapie/aibooktranslator",

  [string]$BucketName = ""
)

$ErrorActionPreference = "Stop"
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

if (-not $BucketName) {
  $BucketName = "$ProjectId-bookreader-pdfs"
}

Write-Host "==> [1/7] 切换目标 GCP 项目: $ProjectId (区域: $Region)"
gcloud config set project $ProjectId

Write-Host "==> [2/7] 启用 Cloud Run / Artifact Registry / Firestore / GCS / Secret Manager / IAM API"
gcloud services enable `
  run.googleapis.com `
  artifactregistry.googleapis.com `
  firestore.googleapis.com `
  storage.googleapis.com `
  secretmanager.googleapis.com `
  iam.googleapis.com `
  iamcredentials.googleapis.com `
  sts.googleapis.com `
  aiplatform.googleapis.com

$ProjectNumber = (gcloud projects describe $ProjectId --format="value(projectNumber)").Trim()

Write-Host "==> [3/7] 创建 Artifact Registry Docker 仓库: bookreader"
$arExists = gcloud artifacts repositories list --location=$Region --filter="name:bookreader" --format="value(name)"
if (-not $arExists) {
  gcloud artifacts repositories create bookreader `
    --repository-format=docker `
    --location=$Region `
    --description="Bookreader private literature workbench container images"
}

Write-Host "==> [4/7] 创建私有 GCS 文献存储桶与 Firestore Native 数据库"
$bucketExists = gcloud storage buckets list --filter="name=$BucketName" --format="value(name)"
if (-not $bucketExists) {
  gcloud storage buckets create "gs://$BucketName" `
    --location=$Region `
    --uniform-bucket-level-access `
    --public-access-prevention
}

$fsExists = gcloud firestore databases list --format="value(name)"
if (-not $fsExists) {
  gcloud firestore databases create --location=$Region --type=firestore-native
}

$secretExists = gcloud secrets list --filter="name:GEMINI_API_KEY" --format="value(name)"
if (-not $secretExists) {
  gcloud secrets create GEMINI_API_KEY --replication-policy="automatic"
  "UNSET_PLACEHOLDER" | gcloud secrets versions add GEMINI_API_KEY --data-file=- | Out-Null
  Write-Host "    已创建 Secret 槽位 GEMINI_API_KEY，请稍后执行: '你的Key' | gcloud secrets versions add GEMINI_API_KEY --data-file=-"
}

Write-Host "==> [5/7] 创建最小权限运行时服务账号与 GitHub 部署服务账号"
$RunnerSaName = "bookreader-runner"
$RunnerSaEmail = "$RunnerSaName@$ProjectId.iam.gserviceaccount.com"
$runnerExists = gcloud iam service-accounts list --filter="email=$RunnerSaEmail" --format="value(email)"
if (-not $runnerExists) {
  gcloud iam service-accounts create $RunnerSaName --display-name="Bookreader Cloud Run Runtime SA"
}

foreach ($role in @("roles/datastore.user", "roles/secretmanager.secretAccessor", "roles/aiplatform.user")) {
  gcloud projects add-iam-policy-binding $ProjectId `
    --member="serviceAccount:$RunnerSaEmail" `
    --role=$role `
    --quiet | Out-Null
}
gcloud storage buckets add-iam-policy-binding "gs://$BucketName" `
  --member="serviceAccount:$RunnerSaEmail" `
  --role="roles/storage.objectAdmin" `
  --quiet | Out-Null

$DeploySaName = "github-deployer"
$DeploySaEmail = "$DeploySaName@$ProjectId.iam.gserviceaccount.com"
$deployExists = gcloud iam service-accounts list --filter="email=$DeploySaEmail" --format="value(email)"
if (-not $deployExists) {
  gcloud iam service-accounts create $DeploySaName --display-name="GitHub Actions OIDC Deployer SA"
}

foreach ($role in @("roles/run.admin", "roles/artifactregistry.writer")) {
  gcloud projects add-iam-policy-binding $ProjectId `
    --member="serviceAccount:$DeploySaEmail" `
    --role=$role `
    --quiet | Out-Null
}
gcloud iam service-accounts add-iam-policy-binding $RunnerSaEmail `
  --member="serviceAccount:$DeploySaEmail" `
  --role="roles/iam.serviceAccountUser" `
  --quiet | Out-Null

Write-Host "==> [6/7] 配置 GitHub Actions OIDC Workload Identity Federation"
$PoolId = "github-actions-pool"
$ProviderId = "github-oidc"

$poolExists = gcloud iam workload-identity-pools list --location="global" --filter="name:$PoolId" --format="value(name)"
if (-not $poolExists) {
  gcloud iam workload-identity-pools create $PoolId `
    --location="global" `
    --display-name="GitHub Actions Pool"
}

$provExists = gcloud iam workload-identity-pools providers list --workload-identity-pool=$PoolId --location="global" --filter="name:$ProviderId" --format="value(name)"
if (-not $provExists) {
  gcloud iam workload-identity-pools providers create-oidc $ProviderId `
    --location="global" `
    --workload-identity-pool=$PoolId `
    --display-name="GitHub OIDC Provider" `
    --issuer-uri="https://token.actions.githubusercontent.com" `
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" `
    --attribute-condition="assertion.repository == '$GithubRepo'"
}

$PrincipalSet = "principalSet://iam.googleapis.com/projects/$ProjectNumber/locations/global/workloadIdentityPools/$PoolId/attribute.repository/$GithubRepo"
gcloud iam service-accounts add-iam-policy-binding $DeploySaEmail `
  --role="roles/iam.workloadIdentityUser" `
  --member=$PrincipalSet `
  --quiet | Out-Null

$WifProviderFull = "projects/$ProjectNumber/locations/global/workloadIdentityPools/$PoolId/providers/$ProviderId"

Write-Host ""
Write-Host "==> [7/7] GCP 初始化完成。请将以下配置添加到 GitHub 仓库 Settings -> Secrets and variables -> Actions -> Variables:"
Write-Host "------------------------------------------------------------------"
Write-Host "GCP_PROJECT_ID         = $ProjectId"
Write-Host "GCP_REGION             = $Region"
Write-Host "GCP_LOCATION           = $Region"
Write-Host "GCS_BUCKET_NAME        = $BucketName"
Write-Host "GCP_WIF_PROVIDER       = $WifProviderFull"
Write-Host "GCP_DEPLOY_SA          = $DeploySaEmail"
Write-Host "GCP_RUNNER_SA          = $RunnerSaEmail"
Write-Host "CF_ACCESS_TEAM_DOMAIN  = <你的团队名>.cloudflareaccess.com"
Write-Host "CF_ACCESS_AUD          = <Cloudflare Zero Trust Access 应用 AUD 标签>"
Write-Host "ALLOWED_USER_EMAILS    = <你的登录白名单邮箱>"
Write-Host "------------------------------------------------------------------"

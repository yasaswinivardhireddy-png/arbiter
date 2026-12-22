#!/usr/bin/env bash
# Builds the images, deploys the kind overlay to a fresh kind cluster and runs the end-to-end
# scenario through the gateway, then checks that the network policies block a direct path to the
# system of record. Needs docker, kind, kubectl and Node.js 22.18+.
set -euo pipefail
cd "$(dirname "$0")/.."

CLUSTER=${CLUSTER:-arbiter}
OVERLAY=deploy/k8s/overlays/kind
NS=arbiter

kind get clusters | grep -qx "$CLUSTER" || kind create cluster --name "$CLUSTER" --wait 120s

docker build -t arbiter/disputes-service:local disputes-service
docker build -t arbiter/gateway:local gateway
docker build -t arbiter/web:local web
for image in disputes-service gateway web; do kind load docker-image --name "$CLUSTER" "arbiter/$image:local"; done

DEMO_PASSWORD=${DEMO_PASSWORD:-arbiter-demo}
cat > "$OVERLAY/secrets.env" <<EOF
SERVICE_TOKEN=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
DEMO_PASSWORD=$DEMO_PASSWORD
LLM_API_KEY=unused-with-the-fake-llm
EOF

kubectl apply -k "$OVERLAY"
kubectl -n "$NS" rollout status statefulset/mongo --timeout=300s
for d in redis fake-llm disputes-service gateway web; do kubectl -n "$NS" rollout status "deployment/$d" --timeout=300s; done
kubectl -n "$NS" get pods -o wide

kubectl -n "$NS" port-forward svc/gateway 18080:8080 >/tmp/pf-gateway.log 2>&1 &
kubectl -n "$NS" port-forward svc/web 18081:8080 >/tmp/pf-web.log 2>&1 &
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -fsS http://localhost:18080/readyz >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://localhost:18080/readyz; echo

GATEWAY_URL=http://localhost:18080 DEMO_PASSWORD=$DEMO_PASSWORD EXPECT_TRIAGE_SOURCE=llm node scripts/e2e.ts

echo "== web edge serves the console and proxies the API"
curl -fsS http://localhost:18081/ | grep -q '<div id="root">'
curl -fsS -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' \
  -d "{\"email\":\"kim@arbiter.test\",\"password\":\"$DEMO_PASSWORD\"}" http://localhost:18081/api/auth/login | grep -qx 200

echo "== network policy: a pod outside the gateway cannot reach the disputes service"
if kubectl run netpol-probe -n default --image=busybox:1.37 --restart=Never --rm -i --quiet --command -- \
     wget -T 5 -qO- http://disputes-service.$NS:8081/actuator/health; then
  echo "FAIL: disputes-service is reachable from outside the gateway" >&2
  exit 1
fi
echo "blocked, as expected"

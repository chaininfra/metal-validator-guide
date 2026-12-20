# Kubernetes manifests (Helm-ready starting point)

- `configmap.yaml` — non-secret config (`config/default.json` contents).
- `secret.example.yaml` — template for alert/reputation/DB secrets (DO NOT commit real values).
- `deployment.yaml` — non-root, probes on /health/live and /health/ready, resource limits,
  migration init-container.
- `service.yaml` — ClusterIP on 8080 (put an authenticated ingress in front if external).

PostgreSQL is expected to be a managed/private instance; never expose it publicly.
Apply: `kubectl apply -f k8s/` (after editing the secret and DB URL).

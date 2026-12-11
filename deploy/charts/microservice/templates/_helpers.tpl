{{/* The workload name: the alias the umbrella chart gave this instance (identity-service, web...). */}}
{{- define "microservice.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "microservice.selectorLabels" -}}
app.kubernetes.io/name: {{ include "microservice.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "microservice.labels" -}}
{{ include "microservice.selectorLabels" . }}
app.kubernetes.io/part-of: yoursarthi
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Values.image.tag | default "unset" | quote }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | quote }}
{{- end -}}

{{- define "microservice.image" -}}
{{- if not .Values.image.repository -}}
{{- fail (printf "%s: image.repository is required" (include "microservice.name" .)) -}}
{{- end -}}
{{- if not .Values.image.tag -}}
{{- fail (printf "%s: image.tag is required (set it in deploy/envs/<env>/image-tags.yaml)" (include "microservice.name" .)) -}}
{{- end -}}
{{- printf "%s:%s" .Values.image.repository .Values.image.tag -}}
{{- end -}}

{{- define "microservice.healthPort" -}}
{{- .Values.healthPort | default .Values.containerPort -}}
{{- end -}}

{{- define "microservice.servicePort" -}}
{{- .Values.service.port | default .Values.containerPort -}}
{{- end -}}

{{/* Environment shared by the main container and the migration initContainer. */}}
{{- define "microservice.envFrom" -}}
{{- range .Values.envFromConfigMaps }}
- configMapRef:
    name: {{ . }}
{{- end }}
{{- range .Values.envFromSecrets }}
- secretRef:
    name: {{ . }}
{{- end }}
{{- range .Values.envFromOptionalSecrets }}
- secretRef:
    name: {{ . }}
    optional: true
{{- end }}
{{- end -}}

{{- define "microservice.env" -}}
{{/* Reported by the build_info metric, so Grafana shows which version each pod runs. */ -}}
- name: APP_VERSION
  value: {{ .Values.image.tag | quote }}
{{- range $name, $value := .Values.env }}
- name: {{ $name }}
  value: {{ $value | toString | quote }}
{{- end }}
{{- end -}}

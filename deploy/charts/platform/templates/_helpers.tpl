{{- define "platform.labels" -}}
app.kubernetes.io/part-of: yoursarthi
app.kubernetes.io/component: platform
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "platform.containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: [ALL]
{{- end -}}

{{/* volumeClaimTemplates entry: include "platform.pvc" (list $ "data" "2Gi") */}}
{{- define "platform.pvc" -}}
{{- $root := index . 0 -}}
- metadata:
    name: {{ index . 1 }}
  spec:
    accessModes: [ReadWriteOnce]
    {{- with $root.Values.storageClassName }}
    storageClassName: {{ . }}
    {{- end }}
    resources:
      requests:
        storage: {{ index . 2 }}
{{- end -}}

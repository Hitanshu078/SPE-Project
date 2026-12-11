{{- define "yoursarthi.labels" -}}
app.kubernetes.io/part-of: yoursarthi
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | quote }}
{{- end -}}

{{/* In-cluster base URL of a workload: yoursarthi.serviceUrl (list $ "identity-service"). */}}
{{- define "yoursarthi.serviceUrl" -}}
{{- $root := index . 0 -}}
{{- $name := index . 1 -}}
{{- $values := index $root.Values $name -}}
{{- $port := (($values.service).port) | default $values.containerPort -}}
{{- printf "http://%s.%s.svc.cluster.local:%v" $name $root.Release.Namespace $port -}}
{{- end -}}

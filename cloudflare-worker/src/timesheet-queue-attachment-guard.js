// Only pass internal SQL column references, never request values.
export function queuedAttachmentGuard(recordReference) {
  return `EXISTS (SELECT 1 FROM timesheet_queue_attachment_guards guard WHERE guard.record_id=${recordReference}
    AND json_valid(guard.manifest_json) AND json_type(guard.manifest_json)='array'
    AND json_array_length(guard.manifest_json)>=3
    AND json_array_length(guard.manifest_json)=(SELECT count(*) FROM record_attachments a WHERE a.record_id=guard.record_id)
    AND json_array_length(guard.manifest_json)=(SELECT count(DISTINCT json_extract(item.value,'$.fieldName')) FROM json_each(guard.manifest_json) item)
    AND NOT EXISTS (SELECT 1 FROM json_each(guard.manifest_json) item WHERE NOT EXISTS
      (SELECT 1 FROM record_attachments a WHERE a.record_id=guard.record_id
       AND a.field_name=json_extract(item.value,'$.fieldName') AND a.file_name=json_extract(item.value,'$.fileName')
       AND a.content_type=json_extract(item.value,'$.contentType') AND a.content_base64=json_extract(item.value,'$.contentBase64')
       AND a.size_bytes=json_extract(item.value,'$.sizeBytes'))))`;
}

param(
  [string]$SourceDir = (Join-Path $PSScriptRoot '..\..\meta-export-2026-11-23'),
  [string]$OutputPath = (Join-Path $PSScriptRoot '..\..\outputs\meta-intake-recovery-2026-11-28\meta-staging-records.json')
)

$ErrorActionPreference = 'Stop'

function Normalize-Key([object]$Value) {
  return ([string]$Value).ToLowerInvariant().Normalize([Text.NormalizationForm]::FormKD) -replace '[^a-z0-9]+', '_' -replace '^_+|_+$', ''
}

function First-Value([object]$Row, [string[]]$Names) {
  $properties = @{}
  foreach ($property in $Row.PSObject.Properties) {
    $properties[(Normalize-Key $property.Name)] = [string]$property.Value
  }
  foreach ($name in $Names) {
    $value = $properties[(Normalize-Key $name)]
    if (-not [string]::IsNullOrWhiteSpace($value)) { return $value.Trim() }
  }
  return ''
}

function Merge-Value([hashtable]$Target, [string]$Name, [string]$Value) {
  if ([string]::IsNullOrWhiteSpace([string]$Target[$Name]) -and -not [string]::IsNullOrWhiteSpace($Value)) { $Target[$Name] = $Value }
}

$outputDirectory = Split-Path -Parent $OutputPath
New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
$recordsByKey = [ordered]@{}
$sourceFiles = Get-ChildItem -LiteralPath $SourceDir -Filter '*.csv' -File | Where-Object { $_.Name -ne 'lead.csv' } | Sort-Object Name

foreach ($file in $sourceFiles) {
  $rowNumber = 1
  foreach ($row in (Import-Csv -LiteralPath $file.FullName)) {
    $id = First-Value $row @('id', 'external_lead_id', 'lead_id')
    $created = First-Value $row @('created_time', 'submitted_at', 'received_at', 'created_at')
    $fullName = First-Value $row @('full_name', 'name', 'contact_name')
    if ([string]::IsNullOrWhiteSpace($fullName)) {
      $fullName = (@(First-Value $row @('first_name'), First-Value $row @('last_name')) | Where-Object { $_ }) -join ' '
    }
    $phone = First-Value $row @('phone', 'phone_number', 'mobile', 'mobile_number')
    $whatsapp = First-Value $row @('whatsapp_number', 'whatsapp', 'whats_app_number')
    $email = First-Value $row @('email', 'email_address')
    $formId = First-Value $row @('form_id')
    $formName = First-Value $row @('form_name')
    $platform = First-Value $row @('platform', 'source_channel', 'channel')
    $interest = First-Value $row @('interested_in', 'what_are_you_interested_in?', 'what_are_you_interested_in?_')
    $propertyType = First-Value $row @('property_type', 'which_property_type_do_you_want_to_go_for?', 'which_property_type?')
    $residentialProperty = First-Value $row @('residential_property_type')
    $commercialProperty = First-Value $row @('commercial_property_type')
    $residentialBudget = First-Value $row @('residential_budget', 'what_is_your_booking_budget_for_residential?')
    $commercialBudget = First-Value $row @('commercial_budget', 'what_is_your_booking_budget_for_commercial?')
    $purpose = First-Value $row @('purpose', 'purpose_of_investment', 'what_is_your_purpose_of_your_investment?', 'select_your_purpose_of_investment')
    $commercialPurpose = First-Value $row @('commercial_investment_purpose', 'what_is_the_purpose_of_your_commercial_investment?')
    $timeline = First-Value $row @('buying_timeline', 'purchase_timeline', 'when_are_you_planning_to_buy?', 'when_do_you_want_to_buy?')
    $city = First-Value $row @('city')
    $country = First-Value $row @('country')
    $campaignId = First-Value $row @('campaign_id')
    $campaignName = First-Value $row @('campaign_name')
    $adsetId = First-Value $row @('adset_id', 'ad_set_id')
    $adsetName = First-Value $row @('adset_name', 'ad_set_name')
    $adId = First-Value $row @('ad_id')
    $adName = First-Value $row @('ad_name')

    $raw = [ordered]@{}
    foreach ($property in $row.PSObject.Properties) { $raw[$property.Name] = [string]$property.Value }
    $raw['external_lead_id'] = $id
    $raw['full_name'] = $fullName
    $raw['phone'] = $phone
    $raw['whatsapp_number'] = $whatsapp
    $raw['email'] = $email
    $raw['submitted_at'] = $created
    $raw['source_file'] = $file.Name
    $raw['source_row'] = $rowNumber
    $raw['ingested_via'] = 'historical_meta_export'
    $raw['source_label'] = 'Meta - Lead Ads'
    $raw['source_channel'] = $platform
    $raw['campaign_id'] = $campaignId
    $raw['campaign_name'] = $campaignName
    $raw['adset_id'] = $adsetId
    $raw['adset_name'] = $adsetName
    $raw['ad_id'] = $adId
    $raw['ad_name'] = $adName
    $raw['form_id'] = $formId
    $raw['form_name'] = $formName
    $raw['interested_in'] = $interest
    $raw['property_type'] = $propertyType
    $raw['residential_property_type'] = $residentialProperty
    $raw['commercial_property_type'] = $commercialProperty
    $raw['residential_budget'] = $residentialBudget
    $raw['commercial_budget'] = $commercialBudget
    $raw['purpose'] = $purpose
    $raw['commercial_investment_purpose'] = $commercialPurpose
    $raw['buying_timeline'] = $timeline
    $raw['city'] = $city
    $raw['country'] = $country
    $raw['platform'] = $platform

    $key = if ($id) { "id:$id" } else { "fallback:$created|$fullName|$phone|$whatsapp|$email|$formId" }
    if (-not $recordsByKey.Contains($key)) {
      $recordsByKey[$key] = $raw
    } else {
      foreach ($name in $raw.Keys) { Merge-Value $recordsByKey[$key] $name ([string]$raw[$name]) }
    }
    $rowNumber++
  }
}

$records = @($recordsByKey.Values)
$json = $records | ConvertTo-Json -Depth 12 -Compress
[IO.File]::WriteAllText([IO.Path]::GetFullPath($OutputPath), $json, [Text.UTF8Encoding]::new($false))
Write-Output ("Prepared {0} unique Meta staging records from {1} CSV exports at {2}" -f $records.Count, $sourceFiles.Count, $OutputPath)

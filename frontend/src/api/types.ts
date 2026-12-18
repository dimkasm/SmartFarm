export type Id = number
export type SensorKind = 'TEMP' | 'MOISTURE'
export type SimulationMode = 'PAUSED' | 'RUNNING'
export type EquipmentMode = 'AUTO' | 'MANUAL'
export type Scenario = 'NORMAL' | 'DRY' | 'HOT' | 'SENSOR_OFFLINE'
export type ResourceKind = 'WATER_L' | 'ENERGY_KWH'
export type PlantingStatus = 'ACTIVE' | 'FINISHED'

export interface Thresholds {
  moisture_min: number
  moisture_target: number
  moisture_max: number
  temp_min: number
  temp_target: number
  temp_max: number
}
export interface Crop extends Thresholds {
  id: Id
  crop_type?: string
  name: string
  growth_days: number
  yield_kg_m2: number
}
export interface Planting extends Thresholds {
  id: Id
  zone_id: Id
  crop_id: Id
  crop_name: string
  quantity: number
  planted_at: string
  expected_at: string
  finished_at: string | null
  status: PlantingStatus
  expected_kg: number
  area_m2_snapshot: number
}
export interface Zone {
  id: Id
  greenhouse_id: Id
  name: string
  area_m2: number
  active_planting_id: Id | null
  has_history?: boolean
}
export interface Greenhouse {
  id: Id
  name: string
  area_m2?: number | null
  layout_version?: number
  zones: Zone[]
}
export interface GreenhouseLayout {
  name: string
  area_m2: number
  layout_version?: number
  zones: { id?: Id; name: string; area_m2: number }[]
}
export interface Farm {
  id: Id
  name: string
  greenhouses: Greenhouse[]
}
export interface Reading {
  sensor_id: Id
  kind: SensorKind
  measured_at: string
  value: number
}
export interface Sensor {
  id: Id
  kind: SensorKind
  status: 'ONLINE' | 'OFFLINE'
  value: number | null
  measured_at: string | null
  is_stale: boolean
}
export interface Equipment {
  id: Id
  zone_id: Id
  kind: 'PUMP' | 'FAN'
  mode: EquipmentMode
  is_on: boolean
  manual_requested: boolean
  power_kw: number
  flow_l_min: number
}
export interface ZoneOverview extends Zone {
  greenhouse_name: string
  scenario: Scenario
  planting: Planting | null
  sensors: Sensor[]
  equipment: Equipment[]
  active_alert_count: number
}
export interface SimState {
  simulated_at: string
  mode: SimulationMode
  pending_step: boolean
  tick_no: number
  heartbeat_at: string | null
  worker_alive: boolean
}
export interface Resources {
  water_l: number
  water_price_per_l: number
  energy_price_per_kwh: number
}
export interface DashboardData {
  simulation: SimState
  resources: Resources
  zones: ZoneOverview[]
  active_alert_count: number
}
export interface AllFarmsDashboard {
  simulation: null
  resources: null
  farm_simulations: Record<number, SimState>
  farm_alert_counts: Record<number, Record<Alert['severity'], number>>
  zones: ZoneOverview[]
  active_alert_count: number
}
export type WorkspaceDashboard = DashboardData | AllFarmsDashboard
export interface Movement {
  id: Id
  kind: ResourceKind
  direction: 'REFILL' | 'USE'
  quantity: number
  unit_price: number
  occurred_at: string
  run_id: Id | null
  zone_id: Id | null
  operation_key: string
}
export interface Alert {
  id: Id
  farm_id: Id
  zone_id: Id | null
  code: 'WATER_EMPTY' | 'SENSOR_OFFLINE_MOISTURE' | 'SENSOR_OFFLINE_TEMP' | 'LOW_MOISTURE' | 'HIGH_TEMP'
  severity: 'WARNING' | 'CRITICAL'
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED'
  opened_at: string
  acknowledged_at: string | null
  resolved_at: string | null
}
export interface Harvest {
  id: Id
  planting_id: Id
  harvested_at: string
  total_kg: number
  waste_kg: number
  good_kg: number
}
export interface ReportTotals {
  water_l: number
  energy_kwh: number
  resource_cost: number
  good_kg: number
  waste_kg: number
  pump_runtime_min: number
  fan_runtime_min: number
  readings_count: number
  out_of_range_count: number
  out_of_range_pct: number | null
}
export interface ZoneReport extends ReportTotals {
  zone_id: Id
  zone_name: string
}
export interface ZonesReport {
  from: string
  to: string
  items: ZoneReport[]
  totals: ReportTotals
}
export interface PlantingReport {
  planting_id: Id
  zone_id: Id
  crop_name: string
  status: PlantingStatus
  expected_kg: number
  good_kg: number
  waste_kg: number
  yield_kg_m2: number
  completion_pct: number
  planted_at: string
  finished_at: string | null
}
export interface Items<T> { items: T[] }
export interface Page<T> extends Items<T> { total: number }

export type BriefingTarget = { farm_id: Id } & (
  | { kind: 'zone'; zone_id: Id; reading_id?: Id | null; run_id?: Id | null }
  | { kind: 'alerts'; zone_id: Id | null; event_id: Id }
  | { kind: 'resources' }
  | { kind: 'dashboard' }
)

export interface BriefingFact {
  kind: string
  label: string
  at?: string | null
  value?: string | null
  unit?: string | null
  threshold?: string | null
  status?: string | null
  target: BriefingTarget
}

export interface BriefingWarning {
  id: string
  code: string
  priority: 'high' | 'medium'
  title: string
  explanation: string
  rule: string
  at: string | null
  facts: BriefingFact[]
  target: BriefingTarget
}

export interface FarmBriefingData {
  farm_id: Id
  farm_name: string
  generated_at: string
  data_as_of: string | null
  time_mode: 'simulation' | 'historical'
  completeness: 'complete' | 'partial' | 'none'
  explanation_source: 'template' | 'model'
  items: BriefingWarning[]
  water: BriefingFact | null
  zones: { name: string; zone_id: Id; last_irrigation: BriefingFact | null }[]
  unavailable: string[]
  telegram_bot_username?: string | null
  telegram_bot_enabled?: boolean
}

export type AssistantDraft = { kind: 'prepare_step' }
  | { kind: 'prepare_acknowledgement'; alert_id: Id }
  | { kind: 'prepare_refill'; quantity_l: number }
  | { kind: 'prepare_stop_irrigation'; zone_id: Id }

export interface AssistantProposal {
  title: string
  detail: string
  expires_at: string
  target: BriefingTarget
  token: string
}

export interface AssistantAnswer {
  farm_id: Id
  source: 'model' | 'local'
  message: string
  evidence: BriefingFact[]
  proposal: AssistantProposal | null
}

export interface AssistantReceipt {
  message: string
  status: 'completed' | 'scheduled'
  target: BriefingTarget
}

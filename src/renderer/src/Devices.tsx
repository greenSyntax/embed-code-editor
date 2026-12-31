import { Check, Usb } from 'lucide-react'
import type { Device, DeviceState } from '../../shared/api'

/** A port without the part that is the same for every port on a Mac or Linux. */
export const shortPort = (address: string): string => address.replace(/^\/dev\/(cu\.|tty\.)?/, '')

/** The device to upload to: the chosen one, or else the only board connected. */
export function uploadTarget(devices: Device[], chosen: string | null): Device | null {
  const connected = devices.filter((device) => device.connected)
  const boards = connected.filter((device) => device.likelyBoard)
  return connected.find((device) => device.address === chosen) ?? (boards.length === 1 ? boards[0]! : null)
}

/** What to call a device. A USB chip's name would not tell anyone which board it is. */
export const deviceName = (device: Device): string => (device.known ? device.name : `the board on ${shortPort(device.address)}`)

interface RowProps {
  detecting: string | null
  onDetect: (device: Device) => void
  device: Device
  selected: boolean
  onChoose: (address: string) => void
}

function Row({ device, selected, onChoose, detecting, onDetect }: RowProps): React.JSX.Element {
  return (
    <li>
      <button
        className="device"
        aria-pressed={selected}
        disabled={!device.connected}
        title={device.connected ? 'Use this device' : undefined}
        onClick={() => onChoose(device.address)}
      >
        <i className="light" data-on={device.connected} aria-hidden />
        <span>
          <strong>{device.name}</strong>
          {!device.drive && <span className="port">{device.address}</span>}
          <small>
            {!device.connected ? 'Disconnected' : device.drive ? 'Ready for a sketch' : 'Connected'}
            {device.usbId && ` · USB ${device.usbId}`}
          </small>
          {device.serialNumber && <small>Serial {device.serialNumber}</small>}
        </span>
        {device.usb && <Usb size={16} aria-hidden />}
        {selected && <Check size={16} aria-hidden />}
      </button>
      {device.usb && device.connected && (
        <button className="small detect" title="Find out which board this is, and choose it" disabled={detecting !== null} onClick={() => onDetect(device)}>
          {detecting === device.address ? 'Detecting…' : 'Detect board'}
        </button>
      )}
    </li>
  )
}

interface Props {
  detecting: string | null
  onDetect: (device: Device) => void
  state: DeviceState
  selected: string | null
  onChoose: (address: string) => void
}

export function Devices({ state, selected, onChoose, detecting, onDetect }: Props): React.JSX.Element {
  const usb = state.devices
    .filter((device) => device.usb)
    .sort((a, b) => Number(b.connected) - Number(a.connected))
  const system = state.devices.filter((device) => !device.usb)
  const row = (device: Device): React.JSX.Element => (
    <Row key={device.address} device={device} selected={device.address === selected} onChoose={onChoose} detecting={detecting} onDetect={onDetect} />
  )
  return (
    <>
      {state.error && <p className="empty" role="status">{state.error}</p>}
      {usb.some((device) => device.connected) && !selected && <p className="empty">Choose the device to use.</p>}
      {usb.length > 0 && <ul aria-label="USB devices">{usb.map(row)}</ul>}
      {!usb.some((device) => device.connected) && (
        <p className="empty">
          No device connected. Plug in your board with a USB cable. If it doesn't appear, the cable may be charge-only
          or the board may need a USB driver.
        </p>
      )}
      {system.length > 0 && (
        <details>
          <summary>Other ports ({system.length})</summary>
          <ul>{system.map(row)}</ul>
        </details>
      )}
    </>
  )
}

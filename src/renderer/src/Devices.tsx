import type { Device, DeviceState } from '../../shared/api'

function Row({ device }: { device: Device }): React.JSX.Element {
  return (
    <li className="device">
      <i className="light" data-on={device.connected} aria-hidden />
      <div>
        <strong>{device.name}</strong>
        <span className="port">{device.address}</span>
        <small>
          {device.connected ? 'Connected' : 'Disconnected'}
          {device.usbId && ` · USB ${device.usbId}`}
        </small>
        {device.serialNumber && <small>Serial {device.serialNumber}</small>}
      </div>
    </li>
  )
}

export function Devices({ state }: { state: DeviceState }): React.JSX.Element {
  const boards = state.devices
    .filter((device) => device.usb)
    .sort((a, b) => Number(b.connected) - Number(a.connected))
  const system = state.devices.filter((device) => !device.usb)
  return (
    <>
      {state.error && <p className="empty" role="status">{state.error}</p>}
      {boards.length > 0 && <ul aria-label="USB devices">{boards.map((device) => <Row key={device.address} device={device} />)}</ul>}
      {!boards.some((device) => device.connected) && (
        <p className="empty">
          No device connected. Plug in your board with a USB cable. If it doesn't appear, the cable may be charge-only
          or the board may need a USB driver.
        </p>
      )}
      {system.length > 0 && (
        <details>
          <summary>Other ports ({system.length})</summary>
          <ul>{system.map((device) => <Row key={device.address} device={device} />)}</ul>
        </details>
      )}
    </>
  )
}

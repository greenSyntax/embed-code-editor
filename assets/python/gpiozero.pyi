# Describes the gpiozero library, so the editor can suggest its parts without having it installed.
# It is never sent to the Raspberry Pi. Names and settings follow gpiozero 2.0.1.
from collections.abc import Callable, Iterable, Iterator
from datetime import time
from typing import Any

_Pin = int | str
_Color = tuple[float, float, float] | str

def __getattr__(name: str) -> Any: ...

class Device:
    pin_factory: Any
    @property
    def value(self) -> Any: ...
    @property
    def values(self) -> Iterator[Any]: ...
    @property
    def is_active(self) -> bool: ...
    @property
    def closed(self) -> bool: ...
    def close(self) -> None:
        """Lets go of the pins, so something else can use them."""
    def __enter__(self): ...
    def __exit__(self, *args: Any) -> None: ...

class GPIODevice(Device):
    @property
    def pin(self) -> Any: ...

class CompositeDevice(Device):
    def __init__(self, *args: Device, _order: list[str] | None = None, pin_factory: Any = None, **kwargs: Device) -> None: ...
    @property
    def all(self) -> tuple[Device, ...]: ...
    def __getitem__(self, index: int) -> Any: ...
    def __len__(self) -> int: ...
    def __iter__(self) -> Iterator[Any]: ...

class SourceMixin:
    source: Iterable[Any] | Device | None
    source_delay: float

class EventsMixin:
    when_activated: Callable[..., Any] | None
    when_deactivated: Callable[..., Any] | None
    @property
    def active_time(self) -> float | None: ...
    @property
    def inactive_time(self) -> float | None: ...
    def wait_for_active(self, timeout: float | None = None) -> bool: ...
    def wait_for_inactive(self, timeout: float | None = None) -> bool: ...

class HoldMixin(EventsMixin):
    when_held: Callable[..., Any] | None
    hold_time: float
    hold_repeat: bool
    @property
    def is_held(self) -> bool: ...
    @property
    def held_time(self) -> float | None: ...

class OutputDevice(SourceMixin, GPIODevice):
    """A pin that can be switched on and off."""
    value: Any
    active_high: bool
    def __init__(self, pin: _Pin | None = None, *, active_high: bool = True, initial_value: bool | None = False, pin_factory: Any = None) -> None: ...
    def on(self) -> None:
        """Switches it on."""
    def off(self) -> None:
        """Switches it off."""
    def toggle(self) -> None:
        """Switches it on if it is off, and off if it is on."""

class DigitalOutputDevice(OutputDevice):
    """A pin that is either on or off."""
    def blink(self, on_time: float = 1, off_time: float = 1, n: int | None = None, background: bool = True) -> None:
        """Switches on and off again and again. Times are in seconds. Without n it never stops."""

class LED(DigitalOutputDevice):
    """A light on a pin, such as LED(17)."""
    @property
    def is_lit(self) -> bool: ...

class Buzzer(DigitalOutputDevice):
    """An active buzzer on a pin, which makes one tone when it is on."""
    def beep(self, on_time: float = 1, off_time: float = 1, n: int | None = None, background: bool = True) -> None:
        """Beeps again and again. Times are in seconds. Without n it never stops."""

class PWMOutputDevice(OutputDevice):
    """A pin with a strength from 0 to 1."""
    frequency: float | None
    def __init__(self, pin: _Pin | None = None, *, active_high: bool = True, initial_value: float | None = 0, frequency: int = 100, pin_factory: Any = None) -> None: ...
    def blink(self, on_time: float = 1, off_time: float = 1, fade_in_time: float = 0, fade_out_time: float = 0, n: int | None = None, background: bool = True) -> None:
        """Switches on and off again and again. Times are in seconds."""
    def pulse(self, fade_in_time: float = 1, fade_out_time: float = 1, n: int | None = None, background: bool = True) -> None:
        """Fades in and out again and again. Times are in seconds."""

class PWMLED(PWMOutputDevice):
    """A light that can be dimmed. Set value from 0 to 1."""
    @property
    def is_lit(self) -> bool: ...

class RGBLED(SourceMixin, Device):
    """A light with a red, a green and a blue pin."""
    value: Any
    color: Any
    red: Any
    green: Any
    blue: Any
    def __init__(self, red: _Pin | None = None, green: _Pin | None = None, blue: _Pin | None = None, *, active_high: bool = True, initial_value: _Color = (0, 0, 0), pwm: bool = True, pin_factory: Any = None) -> None: ...
    @property
    def is_lit(self) -> bool: ...
    def on(self) -> None:
        """Switches all colors on, which gives white."""
    def off(self) -> None:
        """Switches all colors off."""
    def toggle(self) -> None:
        """Changes every color to its opposite."""
    def blink(self, on_time: float = 1, off_time: float = 1, fade_in_time: float = 0, fade_out_time: float = 0, on_color: _Color = (1, 1, 1), off_color: _Color = (0, 0, 0), n: int | None = None, background: bool = True) -> None:
        """Switches between two colors again and again. Times are in seconds."""
    def pulse(self, fade_in_time: float = 1, fade_out_time: float = 1, on_color: _Color = (1, 1, 1), off_color: _Color = (0, 0, 0), n: int | None = None, background: bool = True) -> None:
        """Fades between two colors again and again. Times are in seconds."""

class TonalBuzzer(SourceMixin, CompositeDevice):
    """A passive buzzer that plays notes."""
    value: float | None
    tone: Any
    def __init__(self, pin: _Pin | None = None, *, initial_value: float | None = None, mid_tone: Any = ..., octaves: int = 1, pin_factory: Any = None) -> None: ...
    @property
    def octaves(self) -> int: ...
    @property
    def min_tone(self) -> Any: ...
    @property
    def mid_tone(self) -> Any: ...
    @property
    def max_tone(self) -> Any: ...
    def play(self, tone: Any) -> None:
        """Plays a note, such as "A4", until stop() is called."""
    def stop(self) -> None:
        """Stops the sound."""

class Motor(SourceMixin, CompositeDevice):
    """A motor on a driver board with a forward and a backward pin."""
    value: float
    def __init__(self, forward: _Pin, backward: _Pin, *, enable: _Pin | None = None, pwm: bool = True, pin_factory: Any = None) -> None: ...
    def forward(self, speed: float = 1) -> None:
        """Turns forward. Speed is from 0 to 1."""
    def backward(self, speed: float = 1) -> None:
        """Turns backward. Speed is from 0 to 1."""
    def reverse(self) -> None:
        """Changes the direction and keeps the speed."""
    def stop(self) -> None:
        """Stops the motor."""

class PhaseEnableMotor(SourceMixin, CompositeDevice):
    """A motor on a driver board with a direction and a speed pin."""
    value: float
    def __init__(self, phase: _Pin, enable: _Pin, *, pwm: bool = True, pin_factory: Any = None) -> None: ...
    def forward(self, speed: float = 1) -> None:
        """Turns forward. Speed is from 0 to 1."""
    def backward(self, speed: float = 1) -> None:
        """Turns backward. Speed is from 0 to 1."""
    def reverse(self) -> None:
        """Changes the direction and keeps the speed."""
    def stop(self) -> None:
        """Stops the motor."""

class Servo(SourceMixin, CompositeDevice):
    """A servo. Set value from -1 to 1."""
    value: float | None
    pulse_width: float | None
    def __init__(self, pin: _Pin | None = None, *, initial_value: float | None = 0.0, min_pulse_width: float = 0.001, max_pulse_width: float = 0.002, frame_width: float = 0.02, pin_factory: Any = None) -> None: ...
    @property
    def frame_width(self) -> float: ...
    @property
    def min_pulse_width(self) -> float: ...
    @property
    def max_pulse_width(self) -> float: ...
    def min(self) -> None:
        """Turns to one end."""
    def mid(self) -> None:
        """Turns to the middle."""
    def max(self) -> None:
        """Turns to the other end."""
    def detach(self) -> None:
        """Stops holding the position."""

class AngularServo(Servo):
    """A servo that is set in degrees."""
    angle: float | None
    def __init__(self, pin: _Pin | None = None, *, initial_angle: float | None = 0.0, min_angle: float = -90, max_angle: float = 90, min_pulse_width: float = 0.001, max_pulse_width: float = 0.002, frame_width: float = 0.02, pin_factory: Any = None) -> None: ...
    @property
    def min_angle(self) -> float: ...
    @property
    def max_angle(self) -> float: ...

class InputDevice(GPIODevice):
    """A pin that is read."""
    def __init__(self, pin: _Pin | None = None, *, pull_up: bool | None = False, active_state: bool | None = None, pin_factory: Any = None) -> None: ...
    @property
    def pull_up(self) -> bool | None: ...

class DigitalInputDevice(EventsMixin, InputDevice):
    """A pin that is either on or off, and can call a function when it changes."""
    def __init__(self, pin: _Pin | None = None, *, pull_up: bool | None = False, active_state: bool | None = None, bounce_time: float | None = None, pin_factory: Any = None) -> None: ...

class SmoothedInputDevice(EventsMixin, InputDevice):
    """An input that uses the middle of several readings."""
    threshold: float
    @property
    def queue_len(self) -> int: ...
    @property
    def partial(self) -> bool: ...

class Button(HoldMixin, DigitalInputDevice):
    """A button between a pin and ground, such as Button(2)."""
    when_pressed: Callable[..., Any] | None
    when_released: Callable[..., Any] | None
    def __init__(self, pin: _Pin | None = None, *, pull_up: bool | None = True, active_state: bool | None = None, bounce_time: float | None = None, hold_time: float = 1, hold_repeat: bool = False, pin_factory: Any = None) -> None: ...
    @property
    def is_pressed(self) -> bool: ...
    @property
    def pressed_time(self) -> float | None: ...
    def wait_for_press(self, timeout: float | None = None) -> bool:
        """Waits until the button is pressed, or for this many seconds."""
    def wait_for_release(self, timeout: float | None = None) -> bool:
        """Waits until the button is released, or for this many seconds."""

class LineSensor(SmoothedInputDevice):
    """A sensor that finds a line on the ground."""
    when_line: Callable[..., Any] | None
    when_no_line: Callable[..., Any] | None
    def __init__(self, pin: _Pin | None = None, *, pull_up: bool | None = False, active_state: bool | None = None, queue_len: int = 5, sample_rate: float = 100, threshold: float = 0.5, partial: bool = False, pin_factory: Any = None) -> None: ...
    @property
    def line_detected(self) -> bool: ...
    def wait_for_line(self, timeout: float | None = None) -> bool: ...
    def wait_for_no_line(self, timeout: float | None = None) -> bool: ...

class MotionSensor(SmoothedInputDevice):
    """A PIR sensor that notices movement."""
    when_motion: Callable[..., Any] | None
    when_no_motion: Callable[..., Any] | None
    def __init__(self, pin: _Pin | None = None, *, pull_up: bool | None = False, active_state: bool | None = None, queue_len: int = 1, sample_rate: float = 10, threshold: float = 0.5, partial: bool = False, pin_factory: Any = None) -> None: ...
    @property
    def motion_detected(self) -> bool: ...
    def wait_for_motion(self, timeout: float | None = None) -> bool: ...
    def wait_for_no_motion(self, timeout: float | None = None) -> bool: ...

class LightSensor(SmoothedInputDevice):
    """A light sensor with a capacitor."""
    when_light: Callable[..., Any] | None
    when_dark: Callable[..., Any] | None
    def __init__(self, pin: _Pin | None = None, *, queue_len: int = 5, charge_time_limit: float = 0.01, threshold: float = 0.1, partial: bool = False, pin_factory: Any = None) -> None: ...
    @property
    def charge_time_limit(self) -> float: ...
    @property
    def light_detected(self) -> bool: ...
    def wait_for_light(self, timeout: float | None = None) -> bool: ...
    def wait_for_dark(self, timeout: float | None = None) -> bool: ...

class DistanceSensor(SmoothedInputDevice):
    """An ultrasonic sensor, such as the HC-SR04."""
    when_in_range: Callable[..., Any] | None
    when_out_of_range: Callable[..., Any] | None
    max_distance: float
    threshold_distance: float
    def __init__(self, echo: _Pin | None = None, trigger: _Pin | None = None, *, queue_len: int = 9, max_distance: float = 1, threshold_distance: float = 0.3, partial: bool = False, pin_factory: Any = None) -> None: ...
    @property
    def distance(self) -> float:
        """The distance in meters."""
    @property
    def trigger(self) -> Any: ...
    @property
    def echo(self) -> Any: ...
    @property
    def in_range(self) -> bool: ...
    def wait_for_in_range(self, timeout: float | None = None) -> bool: ...
    def wait_for_out_of_range(self, timeout: float | None = None) -> bool: ...

class RotaryEncoder(EventsMixin, CompositeDevice):
    """A knob that turns in steps."""
    steps: int
    value: float
    when_rotated: Callable[..., Any] | None
    when_rotated_clockwise: Callable[..., Any] | None
    when_rotated_counter_clockwise: Callable[..., Any] | None
    def __init__(self, a: _Pin, b: _Pin, *, bounce_time: float | None = None, max_steps: int = 16, threshold_steps: tuple[int, int] = (0, 0), wrap: bool = False, pin_factory: Any = None) -> None: ...
    @property
    def max_steps(self) -> int: ...
    @property
    def threshold_steps(self) -> tuple[int, int]: ...
    @property
    def wrap(self) -> bool: ...
    def wait_for_rotate(self, timeout: float | None = None) -> bool: ...
    def wait_for_rotate_clockwise(self, timeout: float | None = None) -> bool: ...
    def wait_for_rotate_counter_clockwise(self, timeout: float | None = None) -> bool: ...

class AnalogInputDevice(Device):
    """One input of an analog converter. value is from 0 to 1."""
    @property
    def bits(self) -> int: ...
    @property
    def raw_value(self) -> int: ...
    @property
    def max_voltage(self) -> float: ...
    @property
    def voltage(self) -> float: ...

class MCP3008(AnalogInputDevice):
    """One input, 0 to 7, of an MCP3008 converter on the SPI pins."""
    def __init__(self, channel: int = 0, differential: bool = False, max_voltage: float = 3.3, **spi_args: Any) -> None: ...
    @property
    def channel(self) -> int: ...
    @property
    def differential(self) -> bool: ...

class CompositeOutputDevice(SourceMixin, CompositeDevice):
    value: Any
    def on(self) -> None:
        """Switches everything on."""
    def off(self) -> None:
        """Switches everything off."""
    def toggle(self) -> None:
        """Switches everything to its opposite."""

class LEDCollection(CompositeOutputDevice):
    def __init__(self, *pins: Any, pwm: bool = False, active_high: bool = True, initial_value: Any = False, _order: list[str] | None = None, pin_factory: Any = None, **named_pins: Any) -> None: ...
    @property
    def leds(self) -> tuple[Any, ...]: ...
    @property
    def active_high(self) -> bool: ...

class LEDBoard(LEDCollection):
    """Several lights used together, such as LEDBoard(17, 27, 22)."""
    def on(self, *args: int) -> None:
        """Switches all lights on, or only those with these numbers."""
    def off(self, *args: int) -> None:
        """Switches all lights off, or only those with these numbers."""
    def toggle(self, *args: int) -> None:
        """Switches all lights to their opposite, or only those with these numbers."""
    def blink(self, on_time: float = 1, off_time: float = 1, fade_in_time: float = 0, fade_out_time: float = 0, n: int | None = None, background: bool = True) -> None:
        """Switches all lights on and off again and again. Times are in seconds."""
    def pulse(self, fade_in_time: float = 1, fade_out_time: float = 1, n: int | None = None, background: bool = True) -> None:
        """Fades all lights in and out. Needs pwm=True."""

class LEDBarGraph(LEDCollection):
    """A row of lights that shows a value from 0 to 1."""
    lit_count: int
    def __init__(self, *pins: _Pin, pwm: bool = False, active_high: bool = True, initial_value: float = 0.0, pin_factory: Any = None) -> None: ...

class TrafficLights(LEDBoard):
    """A red, an amber and a green light."""
    red: Any
    amber: Any
    yellow: Any
    green: Any
    def __init__(self, red: _Pin | None = None, amber: _Pin | None = None, green: _Pin | None = None, *, pwm: bool = False, initial_value: Any = False, yellow: _Pin | None = None, pin_factory: Any = None) -> None: ...

class Robot(SourceMixin, CompositeDevice):
    """Two motors, one on each side."""
    value: Any
    left_motor: Any
    right_motor: Any
    def __init__(self, left: Any, right: Any, *, pin_factory: Any = None) -> None: ...
    def forward(self, speed: float = 1, *, curve_left: float = 0, curve_right: float = 0) -> None:
        """Drives forward. Speed is from 0 to 1."""
    def backward(self, speed: float = 1, *, curve_left: float = 0, curve_right: float = 0) -> None:
        """Drives backward. Speed is from 0 to 1."""
    def left(self, speed: float = 1) -> None:
        """Turns left on the spot."""
    def right(self, speed: float = 1) -> None:
        """Turns right on the spot."""
    def reverse(self) -> None:
        """Changes the direction and keeps the speed."""
    def stop(self) -> None:
        """Stops both motors."""

class InternalDevice(EventsMixin, Device): ...

class PolledInternalDevice(InternalDevice):
    event_delay: float

class CPUTemperature(PolledInternalDevice):
    """The Raspberry Pi's own temperature."""
    def __init__(self, sensor_file: str = '/sys/class/thermal/thermal_zone0/temp', *, min_temp: float = 0.0, max_temp: float = 100.0, threshold: float = 80.0, event_delay: float = 5.0, pin_factory: Any = None) -> None: ...
    @property
    def temperature(self) -> float:
        """The temperature in degrees Celsius."""

class TimeOfDay(PolledInternalDevice):
    """Active between two times of the day."""
    def __init__(self, start_time: time, end_time: time, *, utc: bool = True, event_delay: float = 5.0, pin_factory: Any = None) -> None: ...
    @property
    def start_time(self) -> time: ...
    @property
    def end_time(self) -> time: ...
    @property
    def utc(self) -> bool: ...

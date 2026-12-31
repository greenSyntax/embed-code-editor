"""Pretends to be an Arduino Uno's bootloader (STK500v1) on a virtual serial port.

Prints the port, then writes what was uploaded to the given file.
The second argument can be "silent", to never answer, or "garbled", to answer with nonsense."""
import os, sys, tty

target, mood = sys.argv[1], (sys.argv[2:] or [''])[0]
master, slave = os.openpty()
tty.setraw(slave)
print(os.ttyname(slave), flush=True)

memory = bytearray(b'\xff' * 32768)
address = 0

def read(count):
    data = b''
    while len(data) < count:
        data += os.read(master, count - len(data))
    return data

def reply(data=b''):
    os.write(master, b'\x14' + data + b'\x10')

while True:
    command = read(1)
    if mood == 'garbled':
        os.write(master, b'\x00\x00')
    if mood:
        continue
    if command == b'A':    # Get a setting
        read(2); reply(b'\x04')
    elif command == b'B':  # Set device
        read(21); reply()
    elif command == b'E':  # Set extended device
        read(6); reply()
    elif command == b'V':  # Universal
        read(5); reply(b'\x00')
    elif command == b'U':  # Load address, in words
        low, high, _ = read(3); address = (low | high << 8) * 2; reply()
    elif command == b'd':  # Write a page
        high, low, _ = read(3); size = high << 8 | low
        memory[address:address + size] = read(size); read(1); reply()
    elif command == b't':  # Read a page
        high, low, _, _ = read(4); reply(bytes(memory[address:address + (high << 8 | low)]))
    elif command == b'u':  # Read signature: ATmega328P
        read(1); reply(b'\x1e\x95\x0f')
    elif command == b'Q':  # Leave programming mode
        read(1); reply()
        with open(target, 'wb') as file:
            file.write(memory)
    elif command in b'0PR':
        read(1); reply()

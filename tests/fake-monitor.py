"""Stands in for "arduino-cli monitor", which can't open virtual serial ports.

Works in the folder given first. Prints what is added to "board", writes what it receives to "received",
notes each start and stop in "log", and fails the way the real tool does while a file named "busy" exists."""
import os, signal, sys, threading, time

folder, arguments = sys.argv[1], sys.argv[2:]
path = lambda name: os.path.join(folder, name)

def note(text):
    with open(path('log'), 'a') as file:
        file.write(text + '\n')

def stop(*_):
    note('stop')
    os._exit(0)

def receive():
    while data := os.read(0, 4096):
        with open(path('received'), 'ab') as file:
            file.write(data)
    stop()

if os.path.exists(path('busy')):
    sys.exit("Port monitor error: command 'open' failed: Serial port busy")
signal.signal(signal.SIGTERM, stop)
note('start ' + ' '.join(arguments))
threading.Thread(target=receive, daemon=True).start()
with open(path('board'), 'rb') as board:
    board.seek(0, os.SEEK_END)
    while not os.path.exists(path('unplugged')):
        if data := board.read():
            os.write(1, data)
        time.sleep(0.01)
stop()

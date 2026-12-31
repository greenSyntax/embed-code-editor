#!/usr/bin/env python3
"""Stands in for arduino-cli on a first start: two commands at once in an empty folder break each other."""
import json, os, sys, time

data = os.environ['ARDUINO_DIRECTORIES_DATA']
base = os.environ['FAKE_CLI_FOLDER']
ready = os.path.join(data, 'packages', 'builtin')
with open(os.path.join(base, 'commands.txt'), 'a') as log:
    log.write(('ready ' if os.path.isdir(ready) else 'empty ') + ' '.join(sys.argv[1:3]) + '\n')


def fail(message):
    sys.stderr.write(json.dumps({'error': message}, indent=2) + '\n')
    sys.exit(1)


if not os.path.isdir(ready):
    if os.path.exists(os.path.join(base, 'offline')):
        fail('No internet')
    try:
        os.mkdir(os.path.join(base, 'busy'))
    except FileExistsError:
        fail('Another command is setting this up')
    time.sleep(1.5)
    os.makedirs(ready)
    for name in ('package_index.json', 'package_esp32_index.json', 'package_esp8266com_index.json', 'package_rp2040_index.json'):
        with open(os.path.join(data, name), 'w') as file:
            file.write('{}')
if '--watch' in sys.argv:
    sys.stdin.read() if not sys.stdin.closed else None
    while True:
        time.sleep(1)
platform = {'id': 'arduino:avr', 'maintainer': 'Arduino', 'installed_version': '', 'latest_version': '1.8.8',
            'releases': {'1.8.8': {'name': 'Arduino AVR Boards', 'boards': [{'name': 'Arduino Uno'}]}}}
print(json.dumps({'platforms': [platform], 'boards': []}))

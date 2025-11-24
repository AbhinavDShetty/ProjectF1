import os
import fastf1
import matplotlib.pyplot as plt
import numpy as np
from scipy.signal import savgol_filter

os.makedirs('cache', exist_ok=True)
fastf1.Cache.enable_cache('cache')

session = fastf1.get_session(2021, 'Monza', 'Qualifying')
session.load()

laps = session.laps.pick_drivers('HAM')
# print(laps[['LapNumber', 'LapTime','Compound', 'Sector1Time', 'Sector2Time', 'Sector3Time']])



#1️⃣ Plot lap times for a driver (like your example, but with Matplotlib)
plt.figure(figsize=(10,5))
plt.plot(laps['LapNumber'], laps['LapTime'].dt.total_seconds())
plt.title("Hamilton - Lap Times (Monza 2021 Qualifying)")
plt.xlabel("Lap Number")
plt.ylabel("Lap Time (s)")
plt.grid(True)
plt.show()



#2️⃣ Compare lap times between two drivers
ver_laps = session.laps.pick_drivers('VER')
ham_laps = session.laps.pick_drivers('HAM')

plt.plot(ham_laps['LapNumber'], ham_laps['LapTime'].dt.total_seconds(), label='HAM')
plt.plot(ver_laps['LapNumber'], ver_laps['LapTime'].dt.total_seconds(), label='VER')

plt.legend()
plt.title("HAM vs VER — Lap Times")
plt.xlabel("Lap Number")
plt.ylabel("Lap Time (s)")
plt.grid(True)
plt.show()



#3️⃣ Plot tyre compounds used per lap
plt.scatter(laps['LapNumber'], laps['LapTime'].dt.total_seconds(),
            c=laps['Compound'].astype('category').cat.codes)

plt.title("Lap Times Colored by Tyre Compound (HAM)")
plt.xlabel("Lap Number")
plt.ylabel("Lap Time (s)")
plt.colorbar(label="Compound Code")
plt.show()



#4️⃣ Plot speed trace for a single lap (Telemetry Plot)
lap = laps.pick_fastest()

# Add distance column
telemetry = lap.get_car_data().add_distance()

plt.plot(telemetry['Distance'], telemetry['Speed'])
plt.title("Speed trace")
plt.xlabel("Distance (m)")
plt.ylabel("Speed (km/h)")
plt.grid(True)
plt.show()



#5️⃣ Plot throttle, brake, gear, speed together
tel = lap.get_car_data().add_distance()

fig, ax = plt.subplots(4, 1, figsize=(14,10), sharex=True)

ax[0].plot(tel['Distance'], tel['Speed'])
ax[1].plot(tel['Distance'], tel['Throttle'])
ax[2].plot(tel['Distance'], tel['Brake'])
ax[3].plot(tel['Distance'], tel['nGear'])

ax[0].set_ylabel("Speed")
ax[1].set_ylabel("Throttle")
ax[2].set_ylabel("Brake")
ax[3].set_ylabel("Gear")
ax[3].set_xlabel("Distance (m)")

plt.suptitle("Telemetry Breakdown — Fastest Lap")
plt.show()



#6️⃣ Driver racing line (track map)
lap = session.laps.pick_drivers("HAM").pick_fastest()

# Get racing line (GPS positions)
pos = lap.get_pos_data()

# Extract coordinates
x = pos['X'].to_numpy()
y = pos['Y'].to_numpy()

# Smooth the "outline" so it looks clean
x_smooth = savgol_filter(x, window_length=51, polyorder=3)
y_smooth = savgol_filter(y, window_length=51, polyorder=3)

plt.figure(figsize=(10, 6))

# Plot track outline (smoothed lap)
plt.plot(x_smooth, y_smooth, 
         color="gray", linewidth=5, alpha=0.5, label="Track Outline")

# Plot actual racing line
plt.plot(x, y, 
         color="red", linewidth=2, label="Racing Line (HAM)")

plt.title("Monza Track Map with Hamilton’s Racing Line (FastF1)")
plt.xlabel("X Position (m)")
plt.ylabel("Y Position (m)")
plt.axis("equal")
plt.legend()
plt.show()
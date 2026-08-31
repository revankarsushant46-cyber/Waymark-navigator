import urllib.request
import json
import threading
import time
import random

# --- CONFIGURATION ---
URL = "http://127.0.0.1:8081/api/track"
# Make sure your Site ID is inside the quotes:
SITE_ID = "site_1788194642" 
ATTACK_THREADS = 20
REQUESTS_PER_THREAD = 30
# ---------------------

def fire_bot_payload(thread_id):
    for i in range(REQUESTS_PER_THREAD):
        payload = {
            "path": random.choice(["/api/v1/scrape", "/login/bruteforce", "/checkout", "/wp-admin"]),
            "site_id": SITE_ID,
            "load_time": random.randint(5, 45),  # Fast headless browser timing
            "interactions": 0,                     # Zero DOM interactions
            "utm_source": "Botnet_Scraper"
        }
        
        req = urllib.request.Request(URL, method="POST")
        req.add_header("Content-Type", "application/json")
        # Randomize User-Agent per thread/request to simulate a distributed botnet
        fake_bot_id = f"Node-{thread_id}-{random.randint(1000, 9999)}"
        req.add_header("User-Agent", f"HeadlessChrome/91.0 ({fake_bot_id})")
        
        try:
            urllib.request.urlopen(req, data=json.dumps(payload).encode('utf-8'))
        except Exception:
            pass
            
        time.sleep(0.01)

print(f"🚀 LAUNCHING DISTRIBUTED BOTNET ATTACK ON {SITE_ID}...")
threads = []
t0 = time.time()

for i in range(ATTACK_THREADS):
    t = threading.Thread(target=fire_bot_payload, args=(i,))
    t.start()
    threads.append(t)

for t in threads:
    t.join()

print(f"\n✅ ATTACK COMPLETE: Fired {ATTACK_THREADS * REQUESTS_PER_THREAD} distributed bot requests.")
print("Refresh the dashboard now to see the overload alert!")
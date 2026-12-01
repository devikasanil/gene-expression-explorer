# Gene Expression Explorer · Copyright (c) 2026 Devika Sanil · MIT License · GEX-DS26-41F1CF
"""Start the Gene Expression Explorer at http://127.0.0.1:8000"""

import uvicorn

if __name__ == "__main__":
    uvicorn.run("backend.main:app", host="127.0.0.1", port=8000, reload=True)

FROM python:3.13-slim
RUN pip install --no-cache-dir "locust>=2.32,<3"
WORKDIR /locust
COPY locustfile.py browser.py ./
USER 1000
EXPOSE 8089

# Headless by default: LOCUST_USERS / LOCUST_SPAWN_RATE / LOCUST_RUN_TIME (empty = forever) / LOCUST_HOST.
# Set LOCUST_WEB_UI=true to get the web UI on :8089 instead.
ENV LOCUST_HOST=http://frontend \
    LOCUST_USERS=3 \
    LOCUST_SPAWN_RATE=1 \
    LOCUST_WEB_UI=false
CMD ["sh", "-c", "if [ \"$LOCUST_WEB_UI\" = true ]; then exec locust -f locustfile.py; else exec locust -f locustfile.py --headless --exit-code-on-error 0; fi"]

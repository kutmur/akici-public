const job = new URLSearchParams(location.search).get("job");
location.replace(job ? "/?job=" + encodeURIComponent(job) : "/");

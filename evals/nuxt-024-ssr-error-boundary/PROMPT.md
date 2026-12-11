Our product pages have a "You may also like" box fed by an external recommendations service (stubbed in `server/api/recommendations/`). When the service sends data the box doesn't expect, customers who open a product link directly, from search, an email or a shared link, get an error page instead of the product. `/products/2` reproduces it. Navigating to the same product from the home page shows the product, but the box is just missing.

We can't predict what the service will send next, so the product has to render whatever it returns. When the box can't render, show a small fallback in its place with a retry button that tries the recommendations again without reloading the page. When the service is healthy, the recommendations must keep being server-rendered with the rest of the page.

Don't change `app/components/ProductRecommendations.vue`, it's maintained by another team. Don't change `server/` either, it stands in for the vendor's API.

Work from the project files and the official documentation. Don't look up this task or existing solutions to it online.

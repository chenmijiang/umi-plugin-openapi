export function renderSwaggerPage(options: {
  swaggerPath: string;
  swaggerCssPath: string;
  defaultProject: string;
  projects: { projectName?: string }[];
}): string {
  const optionsMarkup = options.projects
    .map((item) => {
      const name = item.projectName || "openapi";
      return `<option value="${name}">${name}</option>`;
    })
    .join("\n");
  return `
import { useEffect, useState } from 'react';
const App = () => {
  const [value, setValue] = useState(${JSON.stringify(options.defaultProject)} );
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      import('${options.swaggerPath}'),
      import('${options.swaggerCssPath}'),
    ]).then(([swagger]) => {
      if (cancelled) return;
      const SwaggerUIBundle = swagger.SwaggerUIBundle || swagger.default;
      SwaggerUIBundle({
        url: \`/umi-plugins_\${value}.json\`,
        dom_id: '#swagger-ui',
      });
    });
    return () => {
      cancelled = true;
    };
  }, [value]);

  return (
    <div
      style={{
        padding: 24,
      }}
    >
      <select
        style={{
          position: "fixed",
          right: "16px",
          top: "8px",
        }}
        onChange={(e) => setValue(e.target.value)}
      >
        ${optionsMarkup}
      </select>
      <div id="swagger-ui" />
    </div>
  );
};
export default App;
`;
}

Your previous {% if structured %}terminal yield{% else %}report{% endif %} cannot be accepted because none of the declared execution targets changed.
Change at least one declared target, then {% if structured %}submit a new terminal yield{% else %}return a new report{% endif %}.
Do not repeat the prior result without making that change.

Declared execution targets:
{% for write in writes %}
- {{ write }}
{% endfor %}
